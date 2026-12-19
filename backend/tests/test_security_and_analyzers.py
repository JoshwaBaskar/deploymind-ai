import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.analyzers.project_analyzer import analyze_workspace
from app.deployment.adapters import analyze_deployment_targets
from app.execution.sandbox import run_isolated_command
from app.security.guardrails import redact_secrets, resolve_safe_path


class TestDeployMindBackend(unittest.TestCase):
    def test_secret_redaction(self):
        raw = "Authorization: Bearer super_secret_token_value_123456 and key=AIzaSy123456789012345678901 ghs_1234567890abcdef1234567890"
        cleaned = redact_secrets(raw)
        self.assertNotIn("super_secret_token_value", cleaned)
        self.assertNotIn("AIzaSy123456", cleaned)
        self.assertNotIn("ghs_1234567890", cleaned)

    def test_sandbox_disables_untrusted_test_execution_by_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            os.environ.pop("DEPLOYMIND_ENABLE_LOCAL_TEST_EXECUTION", None)
            res = run_isolated_command(["python3", "-m", "unittest"], root)
            self.assertFalse(res["passed"])
            self.assertFalse(res["executed"])
            with self.assertRaises(ValueError):
                run_isolated_command(["python3", "-m", "py_compile", "-c"], root)

    def test_env_var_extraction_and_posix_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sub = root / "pkg"
            sub.mkdir()
            (sub / "cfg.py").write_text('import os\nDB = os.getenv("DATABASE_URL")\n', encoding="utf-8")
            report = analyze_workspace(root)
            self.assertIn("DATABASE_URL", report["env_vars"])
            self.assertTrue(all("\\" not in f["file_path"] for f in report["findings"]))

    def test_path_confinement_blocks_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            safe = resolve_safe_path(tmp, "src/main.py")
            self.assertTrue(str(safe).startswith(str(Path(tmp).resolve())))
            with self.assertRaises(ValueError):
                resolve_safe_path(tmp, "../../etc/shadow")

    def test_multi_provider_deployment_detection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "fly.toml").write_text('app = "demo"\n', encoding="utf-8")
            (root / "Dockerfile").write_text("FROM python:3.11-slim\n", encoding="utf-8")
            report = analyze_deployment_targets(root, ["fly.toml", "Dockerfile"], ["DATABASE_URL"])
            self.assertIn("Fly.io", report["detected_providers"])
            self.assertIn("Docker", report["detected_providers"])
            self.assertIn("Multiple deployment configurations", report["ambiguity_notes"])

    def test_project_analyzer_detects_python_syntax_and_security(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "requirements.txt").write_text("fastapi==0.115.6\n", encoding="utf-8")
            (root / "service.py").write_text(
                "import subprocess\ndef run(x):\n    return subprocess.run(['echo', x], shell=True)\n",
                encoding="utf-8",
            )
            (root / "broken.py").write_text("def bad(:\n    pass\n", encoding="utf-8")
            report = analyze_workspace(root)
            self.assertIn("Python", report["languages"])
            self.assertIn("FastAPI", report["frameworks"])
            codes = [f["issue_code"] for f in report["findings"]]
            self.assertTrue(any(c.startswith("PY-SEC-SHELL") for c in codes))
            self.assertTrue(any(c.startswith("PY-SYNTAX") for c in codes))

    def test_sandbox_blocks_unlisted_commands_and_runs_py_compile(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "ok.py").write_text("x = 1 + 1\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                run_isolated_command(["rm", "-rf", "/"], root)
            res = run_isolated_command(["python3", "-m", "py_compile", "ok.py"], root)
            self.assertTrue(res["passed"])


if __name__ == "__main__":
    unittest.main()
