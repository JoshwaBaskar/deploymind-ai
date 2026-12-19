import ast
import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List

IGNORED_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".pytest_cache"}
SECRET_ASSIGN_RE = re.compile(r"(api_?key|secret|token|password|passwd|private_key)", re.IGNORECASE)


def analyze_workspace(workspace_path: Path) -> Dict[str, Any]:
    files: List[str] = []
    languages = set()
    frameworks = set()
    package_managers = set()
    findings: List[Dict[str, Any]] = []
    env_vars = set()

    for dirpath, dirnames, filenames in os.walk(workspace_path):
        dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRS]
        for fname in filenames:
            full = Path(dirpath) / fname
            rel = full.relative_to(workspace_path).as_posix()
            files.append(rel)
            ext = full.suffix.lower()
            if ext == ".py":
                languages.add("Python")
                _scan_python(full, rel, findings, env_vars)
            elif ext in {".ts", ".tsx"}:
                languages.add("TypeScript")
            elif ext in {".js", ".jsx", ".mjs"}:
                languages.add("JavaScript")

    req_file = workspace_path / "requirements.txt"
    if req_file.exists():
        package_managers.add("pip")
        content = req_file.read_text(encoding="utf-8", errors="replace").lower()
        if "fastapi" in content:
            frameworks.add("FastAPI")
        if "django" in content:
            frameworks.add("Django")
        if "flask" in content:
            frameworks.add("Flask")

    pkg_file = workspace_path / "package.json"
    if pkg_file.exists():
        package_managers.add("npm")
        try:
            pkg = json.loads(pkg_file.read_text(encoding="utf-8", errors="replace"))
            deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
            if "react" in deps:
                frameworks.add("React")
            if "next" in deps:
                frameworks.add("Next.js")
            if "express" in deps:
                frameworks.add("Express")
        except json.JSONDecodeError as exc:
            findings.append({
                "issue_code": "PKG-JSON-ERR",
                "title": "Invalid package.json",
                "category": "configuration",
                "severity": "Critical",
                "file_path": "package.json",
                "line_number": exc.lineno,
                "error_message": exc.msg,
            })

    return {
        "languages": sorted(languages),
        "frameworks": sorted(frameworks),
        "package_managers": sorted(package_managers),
        "total_files": len(files),
        "env_vars": sorted(env_vars),
        "findings": findings,
    }


def _scan_python(full_path: Path, rel_path: str, findings: List[Dict[str, Any]], env_vars: set) -> None:
    source = full_path.read_text(encoding="utf-8", errors="replace")
    try:
        tree = ast.parse(source, filename=rel_path)
    except SyntaxError as exc:
        findings.append({
            "issue_code": f"PY-SYNTAX-{exc.lineno or 1}",
            "title": f"Python SyntaxError in {rel_path}",
            "category": "syntax_error",
            "severity": "Critical",
            "file_path": rel_path,
            "line_number": exc.lineno or 1,
            "error_message": str(exc.msg),
        })
        return

    for node in ast.walk(tree):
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
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in {"eval", "exec"}:
            findings.append({
                "issue_code": f"PY-SEC-EVAL-{node.lineno}",
                "title": f"Unsafe {node.func.id}() usage",
                "category": "security",
                "severity": "Critical",
                "file_path": rel_path,
                "line_number": node.lineno,
                "error_message": f"Dynamic execution via {node.func.id}() is unsafe.",
            })
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if node.func.attr in {"run", "Popen", "call"}:
                for kw in node.keywords:
                    if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
                        findings.append({
                            "issue_code": f"PY-SEC-SHELL-{node.lineno}",
                            "title": "Subprocess invoked with shell=True",
                            "category": "security",
                            "severity": "High",
                            "file_path": rel_path,
                            "line_number": node.lineno,
                            "error_message": "Avoid shell=True in subprocess calls.",
                        })
        if isinstance(node, ast.ExceptHandler) and node.type is None:
            findings.append({
                "issue_code": f"PY-REL-EXCEPT-{node.lineno}",
                "title": "Bare except clause",
                "category": "reliability",
                "severity": "Medium",
                "file_path": rel_path,
                "line_number": node.lineno,
                "error_message": "Catch explicit Exception subclasses instead of bare except:.",
            })
        if isinstance(node, ast.Assign):
            for tgt in node.targets:
                if isinstance(tgt, ast.Name) and SECRET_ASSIGN_RE.search(tgt.id):
                    if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str) and len(node.value.value) >= 8:
                        findings.append({
                            "issue_code": f"PY-SEC-SECRET-{node.lineno}",
                            "title": f"Hardcoded credential in {tgt.id}",
                            "category": "security",
                            "severity": "Critical",
                            "file_path": rel_path,
                            "line_number": node.lineno,
                            "error_message": "Move secret values to environment variables.",
                        })
