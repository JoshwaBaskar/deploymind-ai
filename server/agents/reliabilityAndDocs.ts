import { generateMarkdownAI, type LLMConfig } from '../ai/llmProvider.ts';
import { db } from '../db/database.ts';
import { redactSecrets, sanitizeForLLM } from '../security/guardrails.ts';

export interface IncidentInvestigationResult {
  title: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  rootCause: string;
  correlatedSignals: string[];
  recoverySteps: string[];
}

/**
 * Agent 12: Production Reliability Agent
 * Correlates real monitoring failures, open code issues, and optional application log excerpts
 * into an actionable incident report with recovery steps (never fabricating monitoring connections).
 */
export function investigateReliabilityIncident(opts: {
  userId: number;
  projectId: number | null;
  endpointId: number | null;
  title?: string;
  logExcerpt?: string;
}): IncidentInvestigationResult {
  const correlatedSignals: string[] = [];
  const recoverySteps: string[] = [];
  let inferredCause = 'Service health degradation detected across configured checks or application logs.';
  let severity: IncidentInvestigationResult['severity'] = 'High';

  if (opts.endpointId) {
    const ep = db
      .prepare('SELECT id, name, url, last_status_code, last_response_ms, uptime_pct FROM monitoring_endpoints WHERE id = ? AND user_id = ?')
      .get(opts.endpointId, opts.userId) as
      | { id: number; name: string; url: string; last_status_code: number | null; last_response_ms: number | null; uptime_pct: number }
      | undefined;

    if (ep) {
      const recentFails = db
        .prepare('SELECT status_code, response_ms, error_message, checked_at FROM monitoring_results WHERE endpoint_id = ? AND ok = 0 ORDER BY id DESC LIMIT 5')
        .all(ep.id) as Array<{ status_code: number | null; response_ms: number; error_message: string; checked_at: string }>;

      correlatedSignals.push(
        `Endpoint "${ep.name}" (${ep.url}) current uptime: ${ep.uptime_pct}%, last HTTP ${ep.last_status_code ?? 'ERR'} in ${ep.last_response_ms ?? 0}ms.`
      );
      for (const rf of recentFails) {
        correlatedSignals.push(
          `Failed probe at ${rf.checked_at}: HTTP ${rf.status_code ?? 'Timeout/Error'} — ${rf.error_message || 'non-2xx response'}`
        );
      }
      if (ep.last_status_code && ep.last_status_code >= 500) {
        severity = 'Critical';
        inferredCause = `Upstream HTTP 5xx server failure on ${ep.name} (HTTP ${ep.last_status_code}).`;
        recoverySteps.push('Inspect recent container/application logs around the failure timestamp for unhandled exceptions.');
        recoverySteps.push('Verify downstream database connectivity and roll back the latest release if errors started immediately after deploy.');
      } else if (ep.last_status_code === null && recentFails.length > 0) {
        severity = 'Critical';
        inferredCause = `Network timeout or unreachable origin on ${ep.name}.`;
        recoverySteps.push('Verify DNS resolution, TLS certificate validity, and health endpoint process availability.');
      }
    }
  }

  if (opts.projectId) {
    const openIssues = db
      .prepare(`SELECT title, severity, file_path FROM detected_issues WHERE project_id = ? AND repair_status != 'repaired' LIMIT 5`)
      .all(opts.projectId) as Array<{ title: string; severity: string; file_path: string | null }>;
    for (const iss of openIssues) {
      correlatedSignals.push(`Open ${iss.severity} issue in project: ${iss.title} (${iss.file_path || 'config'})`);
    }
  }

  const safeLogs = opts.logExcerpt ? redactSecrets(opts.logExcerpt).slice(0, 4000) : '';
  if (safeLogs) {
    if (/OOM|out of memory|137/i.test(safeLogs)) {
      severity = 'Critical';
      inferredCause = 'Application process exhausted memory limits (OOM / Exit 137).';
      correlatedSignals.push('Log pattern matched: Out-of-memory termination.');
      recoverySteps.push('Increase service memory limit and inspect unbounded in-memory caches or large buffer allocations.');
    } else if (/ECONNREFUSED|timeout|ETIMEDOUT|pool exhausted/i.test(safeLogs)) {
      inferredCause = 'Database or downstream dependency connection timeout / pool exhaustion observed in logs.';
      correlatedSignals.push('Log pattern matched: Downstream connection failure or timeout.');
      recoverySteps.push('Check database connection pool limits, idle timeout settings, and circuit breaker configuration.');
    } else if (/500|Unhandled|Traceback|Exception/i.test(safeLogs)) {
      correlatedSignals.push('Log pattern matched: Unhandled runtime exception / HTTP 500 trace.');
      recoverySteps.push('Copy the stack trace into Bug Intelligence to correlate exact source lines and stage a verified repair.');
    }
  }

  if (recoverySteps.length === 0) {
    recoverySteps.push('Confirm health probe URL is publicly reachable and returning HTTP 2xx.');
    recoverySteps.push('Review recent commits, release risk report, and environment variable configuration.');
  }

  return {
    title: opts.title?.trim() || 'Production Reliability Incident Investigation',
    severity,
    rootCause: inferredCause,
    correlatedSignals:
      correlatedSignals.length > 0
        ? correlatedSignals
        : ['Manual incident investigation opened from Production Reliability Center.'],
    recoverySteps,
  };
}

export type DocArtifactType = 'overview' | 'api' | 'setup' | 'architecture' | 'release_notes';

/**
 * Agent 13: Engineering Documentation Agent
 * Generates real repository-grounded Markdown documentation artifacts.
 */
export async function generateDocumentationArtifact(
  projectId: number,
  docType: DocArtifactType,
  llmConfig: LLMConfig
): Promise<{ title: string; markdown: string; providerUsed: string }> {
  const project = db
    .prepare('SELECT * FROM projects WHERE id = ?')
    .get(projectId) as
    | {
        id: number;
        name: string;
        description: string;
        default_branch: string;
        languages_json: string;
        frameworks_json: string;
        package_managers_json: string;
        build_commands_json: string;
        test_commands_json: string;
        dependencies_json: string;
        folder_summary_json: string;
      }
    | undefined;

  if (!project) {
    throw new Error('Project not found');
  }

  const langs = safeJson<string[]>(project.languages_json, []);
  const frameworks = safeJson<string[]>(project.frameworks_json, []);
  const pkgManagers = safeJson<string[]>(project.package_managers_json, []);
  const buildCmds = safeJson<string[]>(project.build_commands_json, []);
  const testCmds = safeJson<string[]>(project.test_commands_json, []);
  const deps = safeJson<Array<{ name: string; version: string; source: string }>>(project.dependencies_json, []);
  const folder = safeJson<{ totalFiles?: number; keyFiles?: string[] }>(project.folder_summary_json, {});

  const arch = db
    .prepare('SELECT * FROM architecture_reports WHERE project_id = ?')
    .get(projectId) as
    | {
        summary: string;
        api_endpoints_json: string;
        recommendations_json: string;
        mermaid_diagram: string;
      }
    | undefined;
  const deploy = db
    .prepare('SELECT provider, build_command, required_env_vars_json FROM deployment_configurations WHERE project_id = ?')
    .get(projectId) as { provider: string; build_command: string; required_env_vars_json: string } | undefined;
  const repairs = db
    .prepare(`SELECT summary, branch_name, status, updated_at FROM repair_suggestions WHERE project_id = ? AND status IN ('verified', 'pr_created') ORDER BY id DESC LIMIT 10`)
    .all(projectId) as Array<{ summary: string; branch_name: string; status: string; updated_at: string }>;

  const envVars = deploy ? safeJson<string[]>(deploy.required_env_vars_json, []) : [];
  const apiRoutes = arch ? safeJson<Array<{ method: string; routePath: string; filePath: string; lineNumber: number }>>(arch.api_endpoints_json, []) : [];

  const titleMap: Record<DocArtifactType, string> = {
    overview: `${project.name} — Technical Overview`,
    api: `${project.name} — API Reference`,
    setup: `${project.name} — Setup & Environment Guide`,
    architecture: `${project.name} — Architecture Summary`,
    release_notes: `${project.name} — Verified Release Notes`,
  };

  const deterministicBuilder = (): string => {
    if (docType === 'api') {
      return [
        `# ${titleMap.api}`,
        '',
        apiRoutes.length === 0
          ? 'No HTTP route handlers were statically extracted from this workspace.'
          : [
              '| Method | Path | Source Location |',
              '| --- | --- | --- |',
              ...apiRoutes.map((r) => `| \`${r.method}\` | \`${r.routePath}\` | \`${r.filePath}:${r.lineNumber}\` |`),
            ].join('\n'),
      ].join('\n');
    }

    if (docType === 'setup') {
      return [
        `# ${titleMap.setup}`,
        '',
        `## Stack & Tooling`,
        `- **Languages**: ${langs.join(', ') || 'Not detected'}`,
        `- **Package Managers**: ${pkgManagers.join(', ') || 'Not detected'}`,
        `- **Deployment Target**: ${deploy?.provider || 'Unconfigured'}`,
        '',
        `## Build & Test Commands`,
        ...(buildCmds.length > 0 ? buildCmds.map((c) => `- Build: \`${c}\``) : ['- Build: Not detected in manifest']),
        ...(testCmds.length > 0 ? testCmds.map((c) => `- Test: \`${c}\``) : ['- Test: Not detected in manifest']),
        '',
        `## Required Environment Variables (Names Only)`,
        ...(envVars.length > 0 ? envVars.map((v) => `- \`${v}\``) : ['- No environment variable references detected.']),
      ].join('\n');
    }

    if (docType === 'architecture') {
      return [
        `# ${titleMap.architecture}`,
        '',
        arch?.summary || 'Run full project analysis to extract module coupling and API topology.',
        '',
        ...(arch?.mermaid_diagram ? ['```mermaid', arch.mermaid_diagram, '```', ''] : []),
        '## Recommendations',
        ...(arch ? safeJson<string[]>(arch.recommendations_json, []).map((r) => `- ${r}`) : ['- No architecture report recorded yet.']),
      ].join('\n');
    }

    if (docType === 'release_notes') {
      return [
        `# ${titleMap.release_notes}`,
        '',
        repairs.length === 0
          ? 'No verified autonomous repairs have been approved for release notes yet.'
          : repairs.map((r) => `- **${r.summary}** (\`${r.branch_name}\`, status: ${r.status}, ${r.updated_at})`).join('\n'),
      ].join('\n');
    }

    return [
      `# ${titleMap.overview}`,
      '',
      project.description || `Autonomous engineering intelligence profile for **${project.name}**.`,
      '',
      `- **Default Branch**: \`${project.default_branch}\``,
      `- **Languages**: ${langs.join(', ') || 'Unknown'}`,
      `- **Frameworks**: ${frameworks.join(', ') || 'None detected'}`,
      `- **Files Scanned**: ${folder.totalFiles ?? 0}`,
      `- **Tracked Dependencies**: ${deps.length}`,
      '',
      '## Key Dependencies',
      ...(deps.slice(0, 15).map((d) => `- \`${d.name}\` (${d.version}) via \`${d.source}\``)),
    ].join('\n');
  };

  const baseFallback = deterministicBuilder();
  const aiRes = await generateMarkdownAI({
    systemPrompt:
      'You are an engineering documentation specialist. Produce crisp, factual Markdown strictly grounded in the supplied workspace facts. Never invent endpoints or packages.',
    userPrompt: sanitizeForLLM(
      `Document Type: ${docType}\nProject: ${project.name}\n\nFacts:\n${baseFallback}`,
      'project_facts',
      5000
    ),
    config: llmConfig,
    deterministicFallback: () => baseFallback,
  });

  return {
    title: titleMap[docType],
    markdown: aiRes.markdown,
    providerUsed: aiRes.meta.isDeterministicFallback
      ? 'deterministic-rules'
      : `${aiRes.meta.providerUsed} (${aiRes.meta.modelUsed})`,
  };
}

function safeJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
