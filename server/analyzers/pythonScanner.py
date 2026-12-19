#!/usr/bin/env python3
"""
DeployMind AI — Python AST & Security Scanner
Executed safely in read-only mode against isolated project workspaces.
Detects Python syntax errors, unsafe subprocess/eval/deserialization patterns,
SQL string interpolation, hardcoded secret assignments, and missing env vars.
"""

import ast
import json
import os
import re
import sys
from pathlib import Path


SECRET_VAR_RE = re.compile(r"(api_?key|secret|token|password|passwd|private_key)", re.IGNORECASE)
IGNORED_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".pytest_cache"}
PLACEHOLDER_RE = re.compile(r"\b(example|placeholder|changeme|your_[a-z_]+|dummy|sample|mock)\b", re.IGNORECASE)
MAX_PY_FILES = 1500
MAX_FILE_BYTES = 1024 * 1024


def scan_python_file(file_path: Path, rel_path: str):
    findings = []
    env_vars = set()
    try:
        if file_path.stat().st_size > MAX_FILE_BYTES:
            return findings, env_vars, None
        source = file_path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return findings, env_vars, str(exc)

    lines = source.splitlines()

    # Check syntax via Python compiler AST
    try:
        tree = ast.parse(source, filename=rel_path)
    except SyntaxError as exc:
        line_no = exc.lineno or 1
        snippet = lines[line_no - 1] if 0 < line_no <= len(lines) else ""
        findings.append({
            "issue_code": f"PY-SYNTAX-{line_no}",
            "title": f"Python SyntaxError in {rel_path}",
            "category": "syntax_error",
            "severity": "Critical",
            "file_path": rel_path,
            "line_number": line_no,
            "error_message": f"SyntaxError: {exc.msg} at line {line_no}",
            "code_snippet": snippet,
            "rule_id": "py-ast-syntax",
        })
        return findings, env_vars, None

    # Walk AST for security, reliability, and env var references
    for node in ast.walk(tree):
        # 1. os.environ.get("VAR") / os.getenv("VAR") / os.environ["VAR"]
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if node.func.attr in {"getenv", "get"} and node.args:
                arg0 = node.args[0]
                if isinstance(arg0, ast.Constant) and isinstance(arg0.value, str):
                    if isinstance(node.func.value, ast.Name) and node.func.value.id == "os":
                        env_vars.add(arg0.value)
                    elif isinstance(node.func.value, ast.Attribute) and node.func.value.attr == "environ":
                        env_vars.add(arg0.value)

        if isinstance(node, ast.Subscript):
            if isinstance(node.value, ast.Attribute) and node.value.attr == "environ":
                if isinstance(node.slice, ast.Constant) and isinstance(node.slice.value, str):
                    env_vars.add(node.slice.value)

        # 2. Dangerous eval() / exec()
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in {"eval", "exec"}:
            line_no = getattr(node, "lineno", 1)
            findings.append({
                "issue_code": f"PY-SEC-EVAL-{line_no}",
                "title": f"Unsafe dynamic code execution ({node.func.id})",
                "category": "security",
                "severity": "Critical",
                "file_path": rel_path,
                "line_number": line_no,
                "error_message": f"Call to `{node.func.id}()` enables arbitrary code execution if untrusted input reaches it.",
                "code_snippet": lines[line_no - 1] if 0 < line_no <= len(lines) else "",
                "rule_id": "py-unsafe-eval",
            })

        # 3. subprocess.*(..., shell=True)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if node.func.attr in {"run", "Popen", "call", "check_output", "check_call"}:
                for kw in node.keywords:
                    if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
                        line_no = getattr(node, "lineno", 1)
                        findings.append({
                            "issue_code": f"PY-SEC-SHELL-{line_no}",
                            "title": "Command injection risk via subprocess shell=True",
                            "category": "security",
                            "severity": "High",
                            "file_path": rel_path,
                            "line_number": line_no,
                            "error_message": "Subprocess invoked with shell=True. Pass an argument list with shell=False instead.",
                            "code_snippet": lines[line_no - 1] if 0 < line_no <= len(lines) else "",
                            "rule_id": "py-subprocess-shell",
                        })

        # 4. Bare except: pass
        if isinstance(node, ast.ExceptHandler) and node.type is None:
            line_no = getattr(node, "lineno", 1)
            findings.append({
                "issue_code": f"PY-REL-EXCEPT-{line_no}",
                "title": "Bare except clause swallows system & runtime errors",
                "category": "reliability",
                "severity": "Medium",
                "file_path": rel_path,
                "line_number": line_no,
                "error_message": "Bare `except:` catches SystemExit and KeyboardInterrupt and hides root failures.",
                "code_snippet": lines[line_no - 1] if 0 < line_no <= len(lines) else "",
                "rule_id": "py-bare-except",
            })

        # 5. Hardcoded secret string literals
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and SECRET_VAR_RE.search(target.id):
                    if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str) and len(node.value.value) >= 8:
                        if not PLACEHOLDER_RE.search(node.value.value):
                            line_no = getattr(node, "lineno", 1)
                            findings.append({
                                "issue_code": f"PY-SEC-SECRET-{line_no}",
                                "title": f"Potential hardcoded credential in `{target.id}`",
                                "category": "security",
                                "severity": "Critical",
                                "file_path": rel_path,
                                "line_number": line_no,
                                "error_message": f"Variable `{target.id}` appears to contain a literal secret instead of reading from environment configuration.",
                                "code_snippet": f"{target.id} = \"[REDACTED_IN_SCAN]\"",
                                "rule_id": "py-hardcoded-secret",
                            })

        # 6. SQL f-string / % formatting inside cursor.execute(...)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "execute" and node.args:
            arg0 = node.args[0]
            if isinstance(arg0, ast.JoinedStr) or (isinstance(arg0, ast.BinOp) and isinstance(arg0.op, (ast.Mod, ast.Add))):
                line_no = getattr(node, "lineno", 1)
                findings.append({
                    "issue_code": f"PY-SEC-SQLI-{line_no}",
                    "title": "Potential SQL injection via formatted query string",
                    "category": "security",
                    "severity": "Critical",
                    "file_path": rel_path,
                    "line_number": line_no,
                    "error_message": "SQL query uses dynamic string interpolation instead of parameterized placeholders.",
                    "code_snippet": lines[line_no - 1] if 0 < line_no <= len(lines) else "",
                    "rule_id": "py-sqli-format",
                })

    return findings, env_vars, None


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing workspace directory"}))
        sys.exit(1)

    root = Path(sys.argv[1]).resolve()
    if not root.is_dir():
        print(json.dumps({"error": "Workspace directory does not exist", "python_files": [], "findings": [], "env_vars": []}))
        sys.exit(0)

    all_findings = []
    all_env_vars = set()
    py_files = []

    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRS]
        for fname in filenames:
            if len(py_files) >= MAX_PY_FILES:
                break
            if fname.endswith(".py"):
                full = Path(dirpath) / fname
                rel = full.relative_to(root).as_posix()
                py_files.append(rel)
                findings, envs, _ = scan_python_file(full, rel)
                all_findings.extend(findings)
                all_env_vars.update(envs)
        if len(py_files) >= MAX_PY_FILES:
            break

    print(json.dumps({
        "python_files": py_files,
        "findings": all_findings,
        "env_vars": sorted(all_env_vars),
    }))


if __name__ == "__main__":
    main()
