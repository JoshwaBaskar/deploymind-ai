import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { db } from '../db/database.ts';
import { redactSecrets } from '../security/guardrails.ts';

const execFileAsync = promisify(execFile);

export interface ArchitectureModule {
  path: string;
  imports: string[];
  importedByCount: number;
  lineCount: number;
}

export interface ApiEndpointExtract {
  method: string;
  routePath: string;
  filePath: string;
  lineNumber: number;
}

export interface ArchitectureAnalysis {
  summary: string;
  modules: ArchitectureModule[];
  apiEndpoints: ApiEndpointExtract[];
  couplingFindings: string[];
  scalabilityRisks: string[];
  spofFindings: string[];
  recommendations: string[];
  mermaidDiagram: string;
}

export interface ReleaseRiskFactor {
  factor: string;
  category: 'security' | 'reliability' | 'dependencies' | 'testing' | 'configuration' | 'code_review';
  points: number;
  evidence: string;
}

export interface ReleaseRiskReport {
  releaseRef: string;
  riskScore: number;
  riskLevel: 'Low' | 'Moderate' | 'High' | 'Critical';
  factors: ReleaseRiskFactor[];
  recommendation: string;
  verificationRequired: boolean;
}

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next']);

function collectCodeFiles(workspacePath: string): string[] {
  const result: string[] = [];
  function walk(dir: string) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && /\.(py|ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
        result.push(path.relative(workspacePath, abs).replace(/\\/g, '/'));
      }
    }
  }
  walk(workspacePath);
  return result.slice(0, 120);
}

/**
 * Agent 9: Architecture Intelligence Agent
 * Inspects source imports, API route registrations, module coupling, single points of failure,
 * and constructs a real Mermaid dependency diagram.
 */
export function analyzeProjectArchitecture(
  workspacePath: string,
  languages: string[],
  frameworks: string[]
): ArchitectureAnalysis {
  const files = collectCodeFiles(workspacePath);
  const rawEdges: Array<{ from: string; to: string }> = [];
  const apiEndpoints: ApiEndpointExtract[] = [];
  const moduleMap = new Map<string, ArchitectureModule>();
  const spofSet = new Set<string>();
  const scalabilitySet = new Set<string>();

  for (const rel of files) {
    let content = '';
    try {
      content = fs.readFileSync(path.join(workspacePath, rel), 'utf8');
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);
    const imports: string[] = [];

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];

      // JS/TS imports
      const jsImport = line.match(/(?:import\s+.*?\s+from\s+|require\s*\()\s*['"]([^'"]+)['"]/);
      if (jsImport) {
        const spec = jsImport[1];
        if (spec.startsWith('.')) {
          const resolvedRel = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
          const target =
            files.find((f) => f === resolvedRel || f.startsWith(`${resolvedRel}.`) || f === `${resolvedRel}/index.ts`) ||
            resolvedRel;
          imports.push(target);
          if (files.includes(target)) {
            rawEdges.push({ from: rel, to: target });
          }
        }
      }

      // Python imports
      const pyImport = line.match(/^(?:from\s+([A-Za-z0-9_.]+)\s+import|import\s+([A-Za-z0-9_.]+))/);
      if (pyImport && rel.endsWith('.py')) {
        const mod = (pyImport[1] || pyImport[2]).replace(/\./g, '/');
        const target = files.find((f) => f === `${mod}.py` || f.endsWith(`/${mod}.py`));
        if (target && target !== rel) {
          imports.push(target);
          rawEdges.push({ from: rel, to: target });
        }
      }

      // Extract Express / FastAPI / Flask API endpoints
      const expressMatch = line.match(/\b(?:app|router)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/i);
      if (expressMatch) {
        apiEndpoints.push({
          method: expressMatch[1].toUpperCase(),
          routePath: expressMatch[2],
          filePath: rel,
          lineNumber: idx + 1,
        });
      }
      const pyRouteMatch = line.match(/@(?:app|router)\.(get|post|put|patch|delete|route)\(\s*['"]([^'"]+)['"]/i);
      if (pyRouteMatch) {
        apiEndpoints.push({
          method: pyRouteMatch[1].toUpperCase() === 'ROUTE' ? 'ANY' : pyRouteMatch[1].toUpperCase(),
          routePath: pyRouteMatch[2],
          filePath: rel,
          lineNumber: idx + 1,
        });
      }
    }

    // Architectural risk & SPOF checks based on real patterns in code
    if (/sqlite|DatabaseSync|sqlite3\.connect/i.test(content)) {
      spofSet.add(
        `Embedded SQLite database referenced in ${rel}; single-node filesystem persistence limits horizontal multi-instance scaling.`
      );
    }
    if (/new\s+Map\s*\(|in-memory/i.test(content) && /session|state|cache|queue/i.test(content)) {
      scalabilitySet.add(
        `In-memory state structure detected in ${rel}; horizontal replicas will not share state without external Redis/DB backing.`
      );
    }
    if (/setInterval\s*\(/.test(content) && !/leader|lock/i.test(content)) {
      scalabilitySet.add(
        `Background interval worker detected in ${rel}; scaling to multiple instances can trigger duplicate scheduled runs without distributed locking.`
      );
    }

    moduleMap.set(rel, {
      path: rel,
      imports: [...new Set(imports)],
      importedByCount: 0,
      lineCount: lines.length,
    });
  }

  // Compute fan-in
  for (const edge of rawEdges) {
    const targetMod = moduleMap.get(edge.to);
    if (targetMod) targetMod.importedByCount += 1;
  }

  const modules = [...moduleMap.values()].sort((a, b) => b.importedByCount - a.importedByCount);
  const couplingFindings: string[] = [];

  for (const mod of modules) {
    if (mod.imports.length >= 8) {
      couplingFindings.push(
        `High fan-out in ${mod.path} (${mod.imports.length} local module dependencies). Consider splitting coordinator responsibilities.`
      );
    }
    if (mod.importedByCount >= 6) {
      couplingFindings.push(
        `High fan-in hub in ${mod.path} (imported by ${mod.importedByCount} modules); changes here have wide blast radius.`
      );
    }
  }

  // Circular dependency pairs
  const edgeSet = new Set(rawEdges.map((e) => `${e.from}-->${e.to}`));
  for (const edge of rawEdges) {
    if (edgeSet.has(`${edge.to}-->${edge.from}`) && edge.from < edge.to) {
      couplingFindings.push(`Circular module dependency detected between ${edge.from} and ${edge.to}.`);
    }
  }

  if (apiEndpoints.length === 0 && modules.length > 0) {
    scalabilitySet.add('No HTTP route handlers detected; project appears to be a library, CLI, or worker service.');
  }

  // Build Mermaid graph (capped at 16 edges so diagram renders cleanly)
  const sanitizeId = (p: string) => p.replace(/[^A-Za-z0-9]/g, '_');
  const mermaidLines = ['graph LR'];
  const topEdges = rawEdges.slice(0, 16);
  if (topEdges.length === 0) {
    for (const m of modules.slice(0, 6)) {
      mermaidLines.push(`  ${sanitizeId(m.path)}["${m.path}"]`);
    }
  } else {
    const addedNodes = new Set<string>();
    for (const e of topEdges) {
      const fromId = sanitizeId(e.from);
      const toId = sanitizeId(e.to);
      if (!addedNodes.has(fromId)) {
        mermaidLines.push(`  ${fromId}["${path.basename(e.from)}"]`);
        addedNodes.add(fromId);
      }
      if (!addedNodes.has(toId)) {
        mermaidLines.push(`  ${toId}["${path.basename(e.to)}"]`);
        addedNodes.add(toId);
      }
      mermaidLines.push(`  ${fromId} --> ${toId}`);
    }
  }

  const recommendations: string[] = [];
  if (couplingFindings.length > 0) {
    recommendations.push('Introduce interface boundaries or service facades around high fan-in hubs and break circular imports.');
  }
  if (spofSet.size > 0) {
    recommendations.push('Plan managed external database migration or automated volume snapshots for stateful single-node components.');
  }
  if (scalabilitySet.size > 0) {
    recommendations.push('Externalize shared session/scheduler state before enabling multi-replica autoscaling.');
  }
  if (recommendations.length === 0) {
    recommendations.push('Module coupling and architectural boundaries look modular; continue enforcing clear separation of concerns.');
  }

  const summary = `Scanned ${modules.length} source module(s) (${languages.join(', ') || 'Generic'}) using ${
    frameworks.join(', ') || 'standard libraries'
  }. Extracted ${apiEndpoints.length} API endpoint(s), ${couplingFindings.length} coupling note(s), and ${spofSet.size} single-point-of-failure finding(s).`;

  return {
    summary,
    modules: modules.slice(0, 40),
    apiEndpoints: apiEndpoints.slice(0, 50),
    couplingFindings,
    scalabilityRisks: [...scalabilitySet],
    spofFindings: [...spofSet],
    recommendations,
    mermaidDiagram: mermaidLines.join('\n'),
  };
}

/**
 * Agent 10 (Logs Extension): Analyzes pasted deployment / CI build logs for platform-specific faults.
 */
export function analyzeDeploymentLogs(logText: string): {
  detectedIssues: Array<{ pattern: string; cause: string; recommendation: string }>;
  summary: string;
} {
  const safe = redactSecrets(logText);
  const issues: Array<{ pattern: string; cause: string; recommendation: string }> = [];

  if (/ENOSPC|no space left on device/i.test(safe)) {
    issues.push({
      pattern: 'Disk Exhaustion (ENOSPC)',
      cause: 'Build container ran out of ephemeral storage during dependency installation or bundling.',
      recommendation: 'Prune build caches, ignore unnecessary artifacts in .dockerignore, or increase builder disk quota.',
    });
  }
  if (/JavaScript heap out of memory|Killed|OOMKilled|Exit code 137/i.test(safe)) {
    issues.push({
      pattern: 'Memory Limit Exceeded (OOM / Exit 137)',
      cause: 'Build or application process exceeded container memory ceiling.',
      recommendation: 'Increase container RAM allocation or set NODE_OPTIONS="--max-old-space-size=2048" during builds.',
    });
  }
  if (/EADDRINUSE|failed to bind|\bPORT\b|port \d+ is already/i.test(safe)) {
    issues.push({
      pattern: 'Port Binding Misconfiguration',
      cause: 'Application did not bind to the platform-injected PORT environment variable or 0.0.0.0.',
      recommendation: 'Bind server to host 0.0.0.0 and process.env.PORT (or $PORT in container CMD).',
    });
  }
  if (/Missing.*env|ENVIRONMENT VARIABLE|undefined is not|KeyError:/i.test(safe)) {
    issues.push({
      pattern: 'Missing Runtime Environment Variable',
      cause: 'Required configuration key is missing in target deployment platform environment.',
      recommendation: 'Compare required keys in Deployment Intelligence against platform secret settings.',
    });
  }
  if (/npm ERR!|pip.*ERROR:|ResolutionImpossible|Could not find a version/i.test(safe)) {
    issues.push({
      pattern: 'Dependency Resolution Failure',
      cause: 'Package manager could not resolve declared dependency versions or lockfile mismatch occurred.',
      recommendation: 'Regenerate lockfile cleanly and verify Python/Node runtime version parity in deployment config.',
    });
  }

  return {
    detectedIssues: issues,
    summary:
      issues.length > 0
        ? `Identified ${issues.length} platform/deployment failure pattern(s) in provided logs.`
        : 'No known deployment failure signatures matched; inspect raw stack trace in Bug Intelligence.',
  };
}

/**
 * Agent 11: Release Risk Intelligence Agent
 * Computes an explainable, evidence-backed release risk score from stored repository diagnostics.
 */
export async function assessReleaseRisk(projectId: number, releaseRef = 'HEAD'): Promise<ReleaseRiskReport> {
  const project = db
    .prepare('SELECT id, workspace_path, name FROM projects WHERE id = ?')
    .get(projectId) as { id: number; workspace_path: string; name: string } | undefined;

  if (!project) {
    throw new Error('Project not found');
  }

  const factors: ReleaseRiskFactor[] = [];

  const openIssues = db
    .prepare(`SELECT severity, title FROM detected_issues WHERE project_id = ? AND repair_status != 'repaired'`)
    .all(projectId) as Array<{ severity: string; title: string }>;

  const criticalCount = openIssues.filter((i) => i.severity === 'Critical').length;
  const highCount = openIssues.filter((i) => i.severity === 'High').length;
  if (criticalCount > 0) {
    factors.push({
      factor: `${criticalCount} unresolved Critical issue(s)`,
      category: 'security',
      points: Math.min(40, criticalCount * 20),
      evidence: openIssues
        .filter((i) => i.severity === 'Critical')
        .slice(0, 3)
        .map((i) => i.title)
        .join('; '),
    });
  }
  if (highCount > 0) {
    factors.push({
      factor: `${highCount} unresolved High severity issue(s)`,
      category: 'reliability',
      points: Math.min(25, highCount * 10),
      evidence: openIssues
        .filter((i) => i.severity === 'High')
        .slice(0, 3)
        .map((i) => i.title)
        .join('; '),
    });
  }

  const depRisks = db
    .prepare(`SELECT package_name, risk_level, advisory_id FROM dependency_analyses WHERE project_id = ? AND risk_level != 'None'`)
    .all(projectId) as Array<{ package_name: string; risk_level: string; advisory_id: string }>;
  const severeDeps = depRisks.filter((d) => d.risk_level === 'Critical' || d.risk_level === 'High');
  if (severeDeps.length > 0) {
    factors.push({
      factor: `${severeDeps.length} high/critical vulnerable dependency(s)`,
      category: 'dependencies',
      points: Math.min(20, severeDeps.length * 10),
      evidence: severeDeps.map((d) => `${d.package_name} (${d.advisory_id})`).join(', '),
    });
  } else if (depRisks.length > 0) {
    factors.push({
      factor: `${depRisks.length} moderate/unpinned dependency risk(s)`,
      category: 'dependencies',
      points: Math.min(10, depRisks.length * 4),
      evidence: depRisks.slice(0, 4).map((d) => d.package_name).join(', '),
    });
  }

  const reviewHigh = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM code_reviews WHERE project_id = ? AND status = 'open' AND severity IN ('Critical', 'High')`
      )
      .get(projectId) as { cnt: number }
  ).cnt;
  if (reviewHigh > 0) {
    factors.push({
      factor: `${reviewHigh} high-priority AI Code Review finding(s) open`,
      category: 'code_review',
      points: Math.min(15, reviewHigh * 5),
      evidence: 'Open performance or logic maintainability findings require review.',
    });
  }

  const verifications = db
    .prepare('SELECT passed FROM verification_results WHERE project_id = ? ORDER BY id DESC LIMIT 10')
    .all(projectId) as Array<{ passed: number }>;
  const genTests = db
    .prepare('SELECT status FROM generated_tests WHERE project_id = ?')
    .all(projectId) as Array<{ status: string }>;

  const failedVerif = verifications.filter((v) => v.passed === 0).length + genTests.filter((t) => t.status === 'failed').length;
  const passedTotal = verifications.filter((v) => v.passed === 1).length + genTests.filter((t) => t.status === 'passed').length;

  if (failedVerif > 0) {
    factors.push({
      factor: `${failedVerif} failed verification or generated test run(s)`,
      category: 'testing',
      points: 18,
      evidence: 'Recent verification checks did not pass cleanly.',
    });
  } else if (passedTotal === 0) {
    factors.push({
      factor: 'No executed verification test evidence recorded yet',
      category: 'testing',
      points: 8,
      evidence: 'Run generated tests or verify a repair patch before production release.',
    });
  }

  // Check git changed sensitive files if .git exists
  let changedFiles: string[] = [];
  if (fs.existsSync(path.join(project.workspace_path, '.git'))) {
    try {
      const { stdout } = await execFileAsync('git', ['status', '--porcelain'], {
        cwd: project.workspace_path,
        timeout: 4000,
        env: { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' },
      });
      changedFiles = stdout
        .split(/\r?\n/)
        .map((l) => l.slice(3).trim())
        .filter(Boolean);
    } catch {
      changedFiles = [];
    }
  }
  const sensitiveChanged = changedFiles.filter((f) =>
    /(dockerfile|package\.json|requirements\.txt|\.env|render\.yaml|fly\.toml|vercel\.json|k8s\/)/i.test(f)
  );
  if (sensitiveChanged.length > 0) {
    factors.push({
      factor: `${sensitiveChanged.length} sensitive build/deployment file(s) modified`,
      category: 'configuration',
      points: 10,
      evidence: sensitiveChanged.join(', '),
    });
  }

  const deployRow = db
    .prepare('SELECT readiness_score FROM deployment_configurations WHERE project_id = ?')
    .get(projectId) as { readiness_score: number } | undefined;
  if (deployRow && deployRow.readiness_score < 60) {
    factors.push({
      factor: `Low deployment readiness (${deployRow.readiness_score}/100)`,
      category: 'configuration',
      points: 10,
      evidence: 'Missing or ambiguous hosting configuration detected.',
    });
  }

  const riskScore = Math.min(100, factors.reduce((acc, f) => acc + f.points, 0));
  const riskLevel: ReleaseRiskReport['riskLevel'] =
    riskScore >= 70 ? 'Critical' : riskScore >= 45 ? 'High' : riskScore >= 20 ? 'Moderate' : 'Low';
  const verificationRequired = riskScore >= 35 || criticalCount > 0 || failedVerif > 0;

  const recommendation =
    riskLevel === 'Critical'
      ? 'Do not release yet. Resolve Critical findings, fix failing tests, and re-run verification.'
      : riskLevel === 'High'
      ? 'High release risk detected. Review security/dependency findings and require human approval after full verification.'
      : riskLevel === 'Moderate'
      ? 'Moderate risk. Confirm passing test verification and review configuration changes before merging.'
      : 'Low release risk based on recorded checks. Proceed with standard peer review and staged rollout.';

  return {
    releaseRef,
    riskScore,
    riskLevel,
    factors,
    recommendation,
    verificationRequired,
  };
}
