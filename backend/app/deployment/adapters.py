from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import List


@dataclass
class DeploymentCheckItem:
    check_name: str
    category: str
    status: str
    message: str
    recommendation: str


@dataclass
class AdapterResult:
    provider: str
    detected: bool
    config_files: List[str] = field(default_factory=list)
    build_command: str = ""
    output_directory: str = ""
    runtime_info: str = ""
    required_env_vars: List[str] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    checks: List[DeploymentCheckItem] = field(default_factory=list)
    readiness_score: int = 0


class DeploymentAdapter(ABC):
    provider_name: str

    @abstractmethod
    def detect_and_analyze(
        self, workspace_path: Path, files: List[str], referenced_env_vars: List[str]
    ) -> AdapterResult:
        raise NotImplementedError


class ConfigFileDeploymentAdapter(DeploymentAdapter):
    def __init__(
        self,
        provider_name: str,
        match_files: List[str],
        default_runtime: str,
        default_build: str,
        default_output: str,
        prefix: str | None = None,
    ):
        self.provider_name = provider_name
        self.match_files = [m.lower() for m in match_files]
        self.default_runtime = default_runtime
        self.default_build = default_build
        self.default_output = default_output
        self.prefix = prefix.lower() if prefix else None

    def detect_and_analyze(
        self, workspace_path: Path, files: List[str], referenced_env_vars: List[str]
    ) -> AdapterResult:
        matched = [
            f
            for f in files
            if Path(f).name.lower() in self.match_files
            or (self.prefix and f.lower().startswith(self.prefix))
        ]
        if not matched:
            return AdapterResult(provider=self.provider_name, detected=False)

        content = (workspace_path / matched[0]).read_text(encoding="utf-8", errors="replace")
        warnings: List[str] = []
        checks = [
            DeploymentCheckItem(
                check_name=f"{self.provider_name} manifest detected",
                category="config",
                status="pass",
                message=f"Found {', '.join(matched)}",
                recommendation="Keep deployment configuration under Git control.",
            )
        ]
        if not content.strip():
            warnings.append(f"{matched[0]} is empty.")
        return AdapterResult(
            provider=self.provider_name,
            detected=True,
            config_files=matched,
            build_command=self.default_build,
            output_directory=self.default_output,
            runtime_info=self.default_runtime,
            required_env_vars=referenced_env_vars,
            warnings=warnings,
            checks=checks,
            readiness_score=88 if content.strip() else 45,
        )


ADAPTERS: List[DeploymentAdapter] = [
    ConfigFileDeploymentAdapter("Vercel", ["vercel.json"], "Node.js / Edge", "npm run build", "dist"),
    ConfigFileDeploymentAdapter("Render", ["render.yaml"], "Managed Web Service", "npm run build", "dist"),
    ConfigFileDeploymentAdapter("Netlify", ["netlify.toml", "_redirects"], "Static + Functions", "npm run build", "dist"),
    ConfigFileDeploymentAdapter("Cloudflare", ["wrangler.toml", "wrangler.json"], "Workers / Pages", "npx wrangler deploy --dry-run", "dist"),
    ConfigFileDeploymentAdapter("Railway", ["railway.json", "railway.toml"], "Railpack Container", "npm run build", "dist"),
    ConfigFileDeploymentAdapter("Fly.io", ["fly.toml"], "Firecracker MicroVM", "flyctl deploy --local-only", "Container"),
    ConfigFileDeploymentAdapter("AWS", ["buildspec.yml", "samconfig.toml", "template.yaml", "cdk.json"], "AWS ECS / Lambda", "sam build", ".aws-sam"),
    ConfigFileDeploymentAdapter("Microsoft Azure", ["azure-pipelines.yml", "host.json", "staticwebapp.config.json"], "Azure App Service", "npm run build", "dist"),
    ConfigFileDeploymentAdapter("Google Cloud", ["app.yaml", "cloudbuild.yaml"], "Cloud Run / App Engine", "gcloud builds submit", "Container"),
    ConfigFileDeploymentAdapter("Docker", ["Dockerfile"], "Container Image", "docker build .", "Image"),
    ConfigFileDeploymentAdapter("Docker Compose", ["docker-compose.yml", "docker-compose.yaml", "compose.yml"], "Multi-container Stack", "docker compose build", "Stack"),
    ConfigFileDeploymentAdapter("Kubernetes", ["Chart.yaml", "kustomization.yaml"], "Kubernetes Cluster", "kubectl apply --dry-run=client -f .", "Manifests", prefix="k8s/"),
    ConfigFileDeploymentAdapter("Terraform", ["main.tf", "providers.tf"], "Terraform IaC", "terraform validate", "tfplan"),
    ConfigFileDeploymentAdapter("Serverless Framework", ["serverless.yml", "serverless.yaml"], "Serverless FaaS", "npx serverless package", ".serverless"),
]


def analyze_deployment_targets(
    workspace_path: Path, files: List[str], referenced_env_vars: List[str]
) -> dict:
    detected = [
        adapter.detect_and_analyze(workspace_path, files, referenced_env_vars)
        for adapter in ADAPTERS
    ]
    detected = [r for r in detected if r.detected]
    if not detected:
        return {
            "primary_provider": "Unconfigured",
            "detected_providers": [],
            "ambiguity_notes": "No deployment descriptor detected.",
            "readiness_score": 40,
        }
    providers = [r.provider for r in detected]
    return {
        "primary_provider": providers[0] if len(providers) == 1 else f"Multiple ({' / '.join(providers)})",
        "detected_providers": providers,
        "config_files": [cf for r in detected for cf in r.config_files],
        "warnings": [w for r in detected for w in r.warnings],
        "ambiguity_notes": (
            f"Multiple deployment configurations detected ({', '.join(providers)})."
            if len(providers) > 1
            else ""
        ),
        "readiness_score": round(sum(r.readiness_score for r in detected) / len(detected)),
    }
