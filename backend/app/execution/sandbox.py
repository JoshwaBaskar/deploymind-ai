
import os
import sys
import subprocess
from pathlib import Path
from typing import Dict, List


ALLOWED_COMMANDS = {
    ("python3", "-m", "py_compile"),
    ("python", "-m", "py_compile"),
    ("python3", "-m", "unittest"),
    ("python", "-m", "unittest"),
    ("pytest",),
    ("ruff", "check"),
    ("bandit", "-r"),
}


def run_isolated_command(
    cmd: List[str],
    workspace_path: Path
) -> Dict[str, object]:

    if not cmd:
        raise ValueError("Command cannot be empty")

    # Validate command against the allowlist.
    prefix2 = tuple(cmd[:2])
    prefix3 = tuple(cmd[:3])

    if (
        (cmd[0],) not in ALLOWED_COMMANDS
        and prefix2 not in ALLOWED_COMMANDS
        and prefix3 not in ALLOWED_COMMANDS
    ):
        raise ValueError("Command is not allowed")

    # Resolve and validate workspace.
    workspace = workspace_path.resolve()

    if not workspace.is_dir():
        raise ValueError("Workspace directory does not exist")

    # Only syntax-check commands are safe on the host server without container isolation.
    is_py_compile = (
        len(cmd) >= 4
        and cmd[0] in {"python", "python3"}
        and cmd[1:3] == ["-m", "py_compile"]
    )
    is_test_exec = (
        prefix3 in {("python3", "-m", "unittest"), ("python", "-m", "unittest")}
        or cmd[0] == "pytest"
    )
    if is_test_exec and os.environ.get("DEPLOYMIND_ENABLE_LOCAL_TEST_EXECUTION") != "true":
        return {
            "command": " ".join(cmd),
            "passed": False,
            "executed": False,
            "exit_code": -1,
            "stdout": "",
            "stderr": "Untrusted repository test execution is disabled without an isolated container/microVM sandbox.",
        }

    # Validate target paths for syntax-check commands and reject flag injection.
    if is_py_compile:
        target_raw = cmd[3]
        if target_raw.startswith("-"):
            raise ValueError("Invalid target filename")
        target = Path(target_raw)

        if target.is_absolute() or ".." in target.parts:
            raise ValueError("Path traversal is not allowed")

        resolved_target = (workspace / target).resolve()

        if not resolved_target.is_relative_to(workspace):
            raise ValueError("Path traversal is not allowed")

        if not resolved_target.is_file():
            raise ValueError("Target file does not exist")

    for arg in cmd[3:]:
        if arg.startswith("-") and arg not in {"-s", "-p", "-v"}:
            raise ValueError("Unexpected flag in sandbox command")

    # Use a minimal environment.
    env = {
        "PATH": os.environ.get("PATH", ""),
        "PYTHONIOENCODING": "utf-8",
    }

    try:
        execution_cmd = list(cmd)

        # Windows compatibility: use the active Python interpreter.
        if (
            os.name == "nt"
            and execution_cmd[0] in {"python", "python3"}
        ):
            execution_cmd[0] = sys.executable

        result = subprocess.run(
            execution_cmd,
            cwd=workspace,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
            env=env,
            shell=False,
        )

        return {
            "command": " ".join(execution_cmd),
            "passed": result.returncode == 0,
            "exit_code": result.returncode,
            "stdout": result.stdout,
            "stderr": result.stderr,
        }

    except subprocess.TimeoutExpired:
        return {
            "command": " ".join(cmd),
            "passed": False,
            "exit_code": -1,
            "stdout": "",
            "stderr": "Command timed out",
        }

    except OSError as exc:
        return {
            "command": " ".join(cmd),
            "passed": False,
            "exit_code": -1,
            "stdout": "",
            "stderr": str(exc),
        }
