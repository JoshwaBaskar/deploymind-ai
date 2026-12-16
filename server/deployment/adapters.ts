import fs from 'node:fs';
import path from 'node:path';

export interface DeploymentCheckItem {
  checkName: string;
  category: 'config' | 'build' | 'runtime' | 'security';
  status: 'pass' | 'warn' | 'fail';
  message: string;
  recommendation: string;
}

export interface AdapterDetectionResult {
  provider: string;
  detected: boolean;
  configFiles: string[];
  buildCommand: string;
  outputDirectory: string;
  runtimeInfo: string;
  requiredEnvVars: string[];
  warnings: string[];
  checks: DeploymentCheckItem[];
  scoreDelta: number;
}

export interface DeploymentAdapter {
  readonly providerName: string;
  detectAndAnalyze(workspacePath: string, files: string[], referencedEnvVars: string[]): AdapterDetectionResult;
}

function fileExists(workspacePath: string, rel: string): boolean {
  return fs.existsSync(path.join(workspacePath, rel));
}

function readTextSafe(workspacePath: string, rel: string): string {
  try {
    return fs.readFileSync(path.join(workspacePath, rel), 'utf8');
  } catch {
    return '';
  }
}

function createGenericConfigAdapter(opts: {
  providerName: string;
  matchFiles: string[];
  matchPrefix?: string;
  defaultRuntime: string;
  defaultBuild: string;
  defaultOutput: string;
  guidance: string;
}): DeploymentAdapter {
  return {
    providerName: opts.providerName,
    detectAndAnalyze(workspacePath, files, referencedEnvVars) {
      const matched = files.filter((f) => {
        const lower = f.toLowerCase();
        if (opts.matchFiles.some((m) => lower === m.toLowerCase() || lower.endsWith('/' + m.toLowerCase()))) {
          return true;
        }
        if (opts.matchPrefix && lower.startsWith(opts.matchPrefix.toLowerCase())) {
          return true;
        }
        return false;
      });

      if (matched.length === 0) {
        return {
          provider: opts.providerName,
          detected: false,
          configFiles: [],
          buildCommand: '',
          outputDirectory: '',
          runtimeInfo: '',
          requiredEnvVars: [],
          warnings: [],
          checks: [],
          scoreDelta: 0,
        };
      }

      const content = readTextSafe(workspacePath, matched[0]);
      const warnings: string[] = [];
      const checks: DeploymentCheckItem[] = [
        {
          checkName: `${opts.providerName} configuration present`,
          category: 'config',
          status: 'pass',
          message: `Detected ${matched.join(', ')}`,
          recommendation: 'Keep configuration under version control.',
        },
      ];

      if (!content.trim()) {
        warnings.push(`${matched[0]} is empty.`);
        checks.push({
          checkName: `${opts.providerName} file non-empty`,
          category: 'config',
          status: 'fail',
          message: `${matched[0]} has no directives.`,
          recommendation: opts.guidance,
        });
      }

      if (referencedEnvVars.length > 0) {
        checks.push({
          checkName: 'Required environment variable names mapped',
          category: 'runtime',
          status: 'warn',
          message: `${referencedEnvVars.length} environment variable name(s) detected in code; verify they are provisioned in ${opts.providerName}.`,
          recommendation: `Set ${referencedEnvVars.join(', ')} in ${opts.providerName} project environment settings (never commit values).`,
        });
      }

      return {
        provider: opts.providerName,
        detected: true,
        configFiles: matched,
        buildCommand: opts.defaultBuild,
        outputDirectory: opts.defaultOutput,
        runtimeInfo: opts.defaultRuntime,
        requiredEnvVars: referencedEnvVars,
        warnings,
        checks,
        scoreDelta: content.trim() ? 88 : 45,
      };
    },
  };
}

const vercelAdapter: DeploymentAdapter = {
  providerName: 'Vercel',
  detectAndAnalyze(workspacePath, files, referencedEnvVars) {
    const matched = files.filter((f) => f === 'vercel.json' || f.endsWith('/vercel.json'));
    if (matched.length === 0) {
      return {
        provider: 'Vercel',
        detected: false,
        configFiles: [],
        buildCommand: '',
        outputDirectory: '',
        runtimeInfo: '',
        requiredEnvVars: [],
        warnings: [],
        checks: [],
        scoreDelta: 0,
      };
    }

    const raw = readTextSafe(workspacePath, matched[0]);
    const warnings: string[] = [];
    const checks: DeploymentCheckItem[] = [];
    let buildCmd = 'npm run build';
    let outDir = 'dist';

    try {
      const parsed = JSON.parse(raw) as {
        buildCommand?: string;
        outputDirectory?: string;
        rewrites?: unknown[];
      };
      if (parsed.buildCommand) buildCmd = parsed.buildCommand;
      if (parsed.outputDirectory) outDir = parsed.outputDirectory;
      checks.push({
        checkName: 'vercel.json valid JSON',
        category: 'config',
        status: 'pass',
        message: 'vercel.json parsed cleanly.',
        recommendation: 'Keep routing rules minimal.',
      });
      if (!parsed.outputDirectory && fileExists(workspacePath, 'vite.config.ts')) {
        warnings.push('outputDirectory not explicitly specified in vercel.json; defaults to dist or public.');
      }
    } catch {
      warnings.push('vercel.json contains invalid JSON syntax.');
      checks.push({
        checkName: 'vercel.json valid JSON',
        category: 'config',
        status: 'fail',
        message: 'Failed to parse vercel.json.',
        recommendation: 'Fix JSON syntax errors in vercel.json before triggering a Vercel build.',
      });
    }

    return {
      provider: 'Vercel',
      detected: true,
      configFiles: matched,
      buildCommand: buildCmd,
      outputDirectory: outDir,
      runtimeInfo: 'Node.js Serverless / Edge',
      requiredEnvVars: referencedEnvVars,
      warnings,
      checks,
      scoreDelta: warnings.length ? 68 : 92,
    };
  },
};

const dockerAdapter: DeploymentAdapter = {
  providerName: 'Docker',
  detectAndAnalyze(workspacePath, files, referencedEnvVars) {
    const matched = files.filter((f) => path.basename(f).toLowerCase() === 'dockerfile');
    if (matched.length === 0) {
      return {
        provider: 'Docker',
        detected: false,
        configFiles: [],
        buildCommand: '',
        outputDirectory: '',
        runtimeInfo: '',
        requiredEnvVars: [],
        warnings: [],
        checks: [],
        scoreDelta: 0,
      };
    }
    const content = readTextSafe(workspacePath, matched[0]);
    const warnings: string[] = [];
    const checks: DeploymentCheckItem[] = [];

    if (/^FROM\s+\S+:latest/im.test(content)) {
      warnings.push('Dockerfile pins base image with `:latest`, which can introduce unexpected breaking changes.');
      checks.push({
        checkName: 'Pinned base image tag',
        category: 'security',
        status: 'warn',
        message: 'Base image uses mutable :latest tag.',
        recommendation: 'Pin an immutable version tag (e.g., node:22-alpine or python:3.11-slim).',
      });
    } else {
      checks.push({
        checkName: 'Pinned base image tag',
        category: 'security',
        status: 'pass',
        message: 'Base image uses a pinned tag.',
        recommendation: 'Periodically rebuild for OS security patches.',
      });
    }

    if (!/^USER\s+/im.test(content)) {
      warnings.push('Dockerfile runs as root (no non-root USER directive detected).');
      checks.push({
        checkName: 'Non-root container user',
        category: 'security',
        status: 'warn',
        message: 'No USER directive found; container runs as root by default.',
        recommendation: 'Add a non-privileged USER directive before CMD/ENTRYPOINT.',
      });
    }

    if (!/^HEALTHCHECK\s+/im.test(content)) {
      warnings.push('No HEALTHCHECK instruction defined in Dockerfile.');
    }

    const fromMatch = content.match(/^FROM\s+([^\s]+)/im);
    return {
      provider: 'Docker',
      detected: true,
      configFiles: matched,
      buildCommand: 'docker build -t app:release .',
      outputDirectory: 'Container Image',
      runtimeInfo: fromMatch ? `Container (${fromMatch[1]})` : 'Container Runtime',
      requiredEnvVars: referencedEnvVars,
      warnings,
      checks,
      scoreDelta: warnings.length > 1 ? 74 : 90,
    };
  },
};

export const DEPLOYMENT_ADAPTERS: DeploymentAdapter[] = [
  vercelAdapter,
  createGenericConfigAdapter({
    providerName: 'Render',
    matchFiles: ['render.yaml'],
    defaultRuntime: 'Managed Web / Worker Service',
    defaultBuild: 'pip install -r requirements.txt / npm run build',
    defaultOutput: 'dist',
    guidance: 'Define services[], buildCommand, and startCommand in render.yaml.',
  }),
  createGenericConfigAdapter({
    providerName: 'Netlify',
    matchFiles: ['netlify.toml', '_redirects'],
    defaultRuntime: 'Static CDN + Netlify Functions',
    defaultBuild: 'npm run build',
    defaultOutput: 'dist',
    guidance: 'Configure [build] command and publish directory in netlify.toml.',
  }),
  createGenericConfigAdapter({
    providerName: 'Cloudflare',
    matchFiles: ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc'],
    defaultRuntime: 'Cloudflare Workers / Pages',
    defaultBuild: 'npx wrangler deploy --dry-run',
    defaultOutput: 'dist',
    guidance: 'Specify name, main, and compatibility_date in wrangler.toml.',
  }),
  createGenericConfigAdapter({
    providerName: 'Railway',
    matchFiles: ['railway.json', 'railway.toml'],
    defaultRuntime: 'Nixpacks / Railpack Container',
    defaultBuild: 'npm run build',
    defaultOutput: 'dist',
    guidance: 'Configure build and deploy restartPolicy in railway.toml.',
  }),
  createGenericConfigAdapter({
    providerName: 'Fly.io',
    matchFiles: ['fly.toml'],
    defaultRuntime: 'Firecracker MicroVM',
    defaultBuild: 'flyctl deploy --local-only',
    defaultOutput: 'Container Image',
    guidance: 'Ensure internal_port and [http_service] health checks are configured in fly.toml.',
  }),
  createGenericConfigAdapter({
    providerName: 'AWS',
    matchFiles: ['buildspec.yml', 'samconfig.toml', 'template.yaml', 'cdk.json', 'Procfile'],
    defaultRuntime: 'AWS ECS / Lambda / CodeBuild',
    defaultBuild: 'sam build / cdk synth',
    defaultOutput: '.aws-sam/build',
    guidance: 'Validate IAM least-privilege policies and buildspec phases.',
  }),
  createGenericConfigAdapter({
    providerName: 'Microsoft Azure',
    matchFiles: ['azure-pipelines.yml', 'host.json', 'staticwebapp.config.json'],
    defaultRuntime: 'Azure App Service / Static Web Apps / Functions',
    defaultBuild: 'npm run build',
    defaultOutput: 'dist',
    guidance: 'Define stages and target runtime in azure-pipelines.yml or host.json.',
  }),
  createGenericConfigAdapter({
    providerName: 'Google Cloud',
    matchFiles: ['app.yaml', 'cloudbuild.yaml'],
    defaultRuntime: 'Cloud Run / App Engine / Cloud Build',
    defaultBuild: 'gcloud builds submit',
    defaultOutput: 'Container Image',
    guidance: 'Specify runtime or Cloud Run service substitutions in app.yaml / cloudbuild.yaml.',
  }),
  dockerAdapter,
  createGenericConfigAdapter({
    providerName: 'Docker Compose',
    matchFiles: ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'],
    defaultRuntime: 'Multi-container Compose Stack',
    defaultBuild: 'docker compose build',
    defaultOutput: 'Container Stack',
    guidance: 'Verify depends_on healthchecks and restart policies for multi-service orchestration.',
  }),
  createGenericConfigAdapter({
    providerName: 'Kubernetes',
    matchFiles: ['Chart.yaml', 'kustomization.yaml'],
    matchPrefix: 'k8s/',
    defaultRuntime: 'Kubernetes Cluster Workload',
    defaultBuild: 'kubectl apply --dry-run=client -f .',
    defaultOutput: 'Cluster Manifests',
    guidance: 'Set CPU/memory resource limits, livenessProbe, and readinessProbe.',
  }),
  createGenericConfigAdapter({
    providerName: 'Terraform',
    matchFiles: ['main.tf', 'providers.tf', 'terraform.tfvars.example'],
    defaultRuntime: 'Terraform IaC State Engine',
    defaultBuild: 'terraform validate',
    defaultOutput: 'tfplan',
    guidance: 'Configure remote state locking and pin provider versions.',
  }),
  createGenericConfigAdapter({
    providerName: 'Serverless Framework',
    matchFiles: ['serverless.yml', 'serverless.yaml', 'serverless.ts'],
    defaultRuntime: 'Serverless FaaS',
    defaultBuild: 'npx serverless package',
    defaultOutput: '.serverless',
    guidance: 'Verify stage variables, memorySize, and IAM role statements in serverless.yml.',
  }),
];

export interface AggregatedDeploymentReport {
  primaryProvider: string;
  detectedProviders: string[];
  configFiles: string[];
  buildCommand: string;
  outputDirectory: string;
  runtimeInfo: string;
  requiredEnvVars: string[];
  warnings: string[];
  checks: DeploymentCheckItem[];
  readinessScore: number;
  ambiguityNotes: string;
}

export function analyzeDeploymentTargets(
  workspacePath: string,
  files: string[],
  referencedEnvVars: string[]
): AggregatedDeploymentReport {
  const results = DEPLOYMENT_ADAPTERS.map((adapter) =>
    adapter.detectAndAnalyze(workspacePath, files, referencedEnvVars)
  ).filter((r) => r.detected);

  if (results.length === 0) {
    return {
      primaryProvider: 'Unconfigured',
      detectedProviders: [],
      configFiles: [],
      buildCommand: fs.existsSync(path.join(workspacePath, 'package.json'))
        ? 'npm run build'
        : fs.existsSync(path.join(workspacePath, 'requirements.txt'))
        ? 'pip install -r requirements.txt'
        : 'Not detected',
      outputDirectory: 'Not detected',
      runtimeInfo: 'Runtime inferred from source only',
      requiredEnvVars: referencedEnvVars,
      warnings: [
        'No deployment configuration file detected (e.g. Dockerfile, render.yaml, vercel.json, fly.toml, app.yaml, main.tf).',
      ],
      checks: [
        {
          checkName: 'Deployment target manifest',
          category: 'config',
          status: 'warn',
          message: 'No provider-specific deployment descriptor found in repository root.',
          recommendation: 'Add a Dockerfile, render.yaml, fly.toml, vercel.json, or Kubernetes manifest.',
        },
      ],
      readinessScore: 42,
      ambiguityNotes: 'No explicit deployment target found; cannot infer intended hosting platform.',
    };
  }

  const allProviders = results.map((r) => r.provider);
  const ambiguityNotes =
    results.length > 1
      ? `Multiple deployment configurations detected (${allProviders.join(', ')}). Confirm the primary production target before deploying.`
      : '';

  const primary = results[0];
  const allConfigFiles = results.flatMap((r) => r.configFiles);
  const allWarnings = results.flatMap((r) => r.warnings);
  if (ambiguityNotes) allWarnings.unshift(ambiguityNotes);
  const allChecks = results.flatMap((r) => r.checks);
  const avgScore = Math.round(results.reduce((acc, r) => acc + r.scoreDelta, 0) / results.length);

  return {
    primaryProvider: results.length > 1 ? `Multiple (${allProviders.join(' / ')})` : primary.provider,
    detectedProviders: allProviders,
    configFiles: allConfigFiles,
    buildCommand: primary.buildCommand,
    outputDirectory: primary.outputDirectory,
    runtimeInfo: primary.runtimeInfo,
    requiredEnvVars: referencedEnvVars,
    warnings: allWarnings,
    checks: allChecks,
    readinessScore: avgScore,
    ambiguityNotes,
  };
}
