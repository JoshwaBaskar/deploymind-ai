import fs from 'node:fs';
import path from 'node:path';
import type { WebSocket } from 'ws';
import {
  diagnoseAndProposeRepair,
  getDefaultLLMConfig,
  type LLMConfig,
} from '../ai/llmProvider.ts';
import { analyzeProjectWorkspace } from '../analyzers/projectAnalyzer.ts';
import { db } from '../db/database.ts';
import { analyzeDeploymentTargets } from '../deployment/adapters.ts';
import {
  commitRepairToBranch,
  createUnifiedDiff,
  runIsolatedVerification,
} from '../execution/sandbox.ts';
import { hasProjectAccess, recordAuditLog } from '../security/auth.ts';
import { resolveSafePath } from '../security/guardrails.ts';
import {
  analyzeProjectArchitecture,
  assessReleaseRisk,
} from './architectureAndRisk.ts';
import {
  generateTestsForWorkspace,
  runCodeReviewAgent,
} from './codeReviewAndTesting.ts';
import { generateDocumentationArtifact } from './reliabilityAndDocs.ts';
import { analyzeDependencyIntelligence } from './securityAndDependencies.ts';

export interface AgentDescriptor {
  id: string;
  name: string;
  phase: string;
  responsibility: string;
  inputs: string[];
  outputs: string[];
  permissions: string[];
  executionBoundary: string;
}

export const AGENT_REGISTRY: AgentDescriptor[] = [
  {
    id: 'repository-intelligence',
    name: 'Repository Intelligence Agent',
    phase: 'Phase 1',
    responsibility: 'Scans file tree, detects languages, frameworks, package managers, build/test commands, and missing configs.',
    inputs: ['workspace_path'],
    outputs: ['languages_json', 'frameworks_json', 'dependencies_json', 'folder_summary_json'],
    permissions: ['workspace:read'],
    executionBoundary: 'Read-only workspace inspection confined by resolveSafePath.',
  },
  {
    id: 'ai-code-review',
    name: 'AI Code Review Agent',
    phase: 'Phase 1',
    responsibility: 'Detects duplicated code, maintainability issues, blocking sync I/O, logic bugs, and standards violations.',
    inputs: ['workspace_path', 'source_files'],
    outputs: ['code_reviews'],
    permissions: ['workspace:read'],
    executionBoundary: 'Static analysis + optional sanitized LLM review citing real files & lines only.',
  },
  {
    id: 'bug-detection-debugging',
    name: 'Bug Detection & Debugging Agent',
    phase: 'Phase 1',
    responsibility: 'Detects AST/syntax/runtime bugs, parses stack traces, separates confirmed vs potential issues, explains root causes.',
    inputs: ['workspace_path', 'logs_optional'],
    outputs: ['detected_issues'],
    permissions: ['workspace:read', 'binary:python-ast', 'binary:node-check'],
    executionBoundary: 'Read-only syntax validation via shell: false binary execution.',
  },
  {
    id: 'autonomous-repair',
    name: 'Autonomous Repair Agent',
    phase: 'Phase 1',
    responsibility: 'Generates minimal code patches with unified diffs and confidence explanations on isolated branches.',
    inputs: ['detected_issue', 'source_file'],
    outputs: ['repair_suggestions', 'repair_files'],
    permissions: ['repair:stage_only'],
    executionBoundary: 'Never modifies main/production branches or auto-merges; requires explicit human approval.',
  },
  {
    id: 'ai-test-generation',
    name: 'AI Test Generation Agent',
    phase: 'Phase 2',
    responsibility: 'Identifies coverage gaps, generates unit/integration/regression tests with edge cases, and tracks execution state.',
    inputs: ['workspace_path', 'source_files'],
    outputs: ['generated_tests'],
    permissions: ['workspace:sandbox_test_write'],
    executionBoundary: 'Distinguishes generated tests from executed tests; executes only via allowlisted test runners.',
  },
  {
    id: 'verification',
    name: 'Verification Agent',
    phase: 'Phase 1',
    responsibility: 'Executes allowlisted test/lint/syntax suites on isolated branches and compares before/after issue counts.',
    inputs: ['repair_suggestion', 'workspace_path'],
    outputs: ['verification_results'],
    permissions: ['git:isolated_branch', 'binary:test_allowlist'],
    executionBoundary: 'shell: false execution with automatic rollback if checks fail or issues regress.',
  },
  {
    id: 'devsecops-intelligence',
    name: 'DevSecOps Intelligence Agent',
    phase: 'Phase 2',
    responsibility: 'Detects hardcoded secrets, eval/shell=True/XSS sinks, insecure containers, and redacts credentials before prompts.',
    inputs: ['workspace_path'],
    outputs: ['detected_issues(security)', 'audit_logs'],
    permissions: ['workspace:read', 'guardrails:redact'],
    executionBoundary: 'Never exposes credentials to LLM prompts or stored stdout logs.',
  },
  {
    id: 'dependency-intelligence',
    name: 'Dependency Intelligence Agent',
    phase: 'Phase 2',
    responsibility: 'Audits manifests and lockfiles for unpinned dependencies, known advisories, and upgrade risks.',
    inputs: ['dependencies', 'lockfiles'],
    outputs: ['dependency_analyses'],
    permissions: ['workspace:read'],
    executionBoundary: 'Never auto-upgrades dependencies without verification.',
  },
  {
    id: 'architecture-intelligence',
    name: 'Architecture Intelligence Agent',
    phase: 'Phase 3',
    responsibility: 'Builds module import graphs, extracts API endpoints, flags high coupling & SPOFs, generates Mermaid diagrams.',
    inputs: ['workspace_path'],
    outputs: ['architecture_reports'],
    permissions: ['workspace:read'],
    executionBoundary: 'Read-only structural graph inspection.',
  },
  {
    id: 'deployment-intelligence',
    name: 'Deployment Intelligence Agent',
    phase: 'Phase 3',
    responsibility: 'Runs 14 modular hosting adapters, maps env var names, analyzes deployment logs, flags multi-provider ambiguity.',
    inputs: ['workspace_path', 'config_files', 'deploy_logs_optional'],
    outputs: ['deployment_configurations', 'deployment_checks'],
    permissions: ['workspace:read'],
    executionBoundary: 'Config & log analysis only; never deploys automatically.',
  },
  {
    id: 'release-risk-intelligence',
    name: 'Release Risk Intelligence Agent',
    phase: 'Phase 3',
    responsibility: 'Computes explainable evidence-weighted release risk scores across issues, tests, deps, and config diffs.',
    inputs: ['project_diagnostics', 'git_status'],
    outputs: ['release_assessments'],
    permissions: ['diagnostics:read'],
    executionBoundary: 'Every score point maps strictly to recorded evidence.',
  },
  {
    id: 'production-reliability',
    name: 'Production Reliability Agent',
    phase: 'Phase 4',
    responsibility: 'Probes SSRF-safe public health URLs, correlates logs & failed checks, creates incidents & recovery playbooks.',
    inputs: ['monitoring_endpoints', 'monitoring_results', 'log_excerpt'],
    outputs: ['incidents', 'monitoring_results'],
    permissions: ['http:ssrf_validated_probe'],
    executionBoundary: 'Blocks loopback, RFC1918, and cloud metadata endpoints; never simulates missing connections.',
  },
  {
    id: 'engineering-documentation',
    name: 'Engineering Documentation Agent',
    phase: 'Phase 5',
    responsibility: 'Generates repository-grounded Overview, API Reference, Setup, Architecture, and Release Notes Markdown.',
    inputs: ['project_profile', 'architecture_reports', 'verified_repairs'],
    outputs: ['documentation_artifacts'],
    permissions: ['diagnostics:read'],
    executionBoundary: 'Read-only synthesis from verified workspace records.',
  },
  {
    id: 'team-collaboration',
    name: 'Team Collaboration Agent',
    phase: 'Phase 5',
    responsibility: 'Enforces organization memberships, repository-level RBAC, approval gating, notifications, and audit logs.',
    inputs: ['organizations', 'team_memberships', 'repository_permissions'],
    outputs: ['audit_logs', 'notifications'],
    permissions: ['rbac:enforce'],
    executionBoundary: 'Every endpoint validates authenticated user access and tenant boundaries.',
  },
];

// Connected WebSocket subscribers keyed by taskId ('*' receives authorized tasks for the user)
const subscribers = new Map<string, Set<{ ws: WebSocket; userId: number }>>();

export function subscribeTaskSocket(taskId: string, userId: number, ws: WebSocket): void {
  const key = String(taskId);
  if (!subscribers.has(key)) {
    subscribers.set(key, new Set());
  }
  const entry = { ws, userId };
  subscribers.get(key)!.add(entry);
  ws.on('close', () => {
    subscribers.get(key)?.delete(entry);
  });
}

function broadcastTaskEvent(taskId: number, payload: Record<string, unknown>): void {
  const taskRow = db
    .prepare('SELECT project_id FROM agent_tasks WHERE id = ?')
    .get(taskId) as { project_id: number } | undefined;
  const projectId = taskRow?.project_id;
  if (!projectId) return;

  const message = JSON.stringify({ taskId, timestamp: new Date().toISOString(), ...payload });
  for (const key of [String(taskId), '*']) {
    const sockets = subscribers.get(key);
    if (!sockets) continue;
    for (const sub of sockets) {
      if (sub.ws.readyState === 1 && hasProjectAccess(projectId, sub.userId, 'read')) {
        sub.ws.send(message);
      }
    }
  }
}

export function getUserLLMConfig(userId: number): LLMConfig {
  const defaults = getDefaultLLMConfig();
  const row = db
    .prepare('SELECT provider, ollama_base_url, ollama_model, gemini_model FROM llm_settings WHERE user_id = ?')
    .get(userId) as
    | { provider: string; ollama_base_url: string; ollama_model: string; gemini_model: string }
    | undefined;
  if (!row) return defaults;
  return {
    provider: row.provider === 'gemini' ? 'gemini' : row.provider === 'auto' ? 'auto' : 'ollama',
    ollamaBaseUrl: row.ollama_base_url || defaults.ollamaBaseUrl,
    ollamaModel: row.ollama_model || defaults.ollamaModel,
    geminiModel: row.gemini_model || defaults.geminiModel,
  };
}

function logExecution(
  taskId: number,
  agentName: string,
  stage: string,
  status: 'running' | 'completed' | 'failed',
  summary: string,
  details: Record<string, unknown>,
  durationMs: number
): void {
  db.prepare(
    `INSERT INTO agent_executions (task_id, agent_name, stage, status, summary, details_json, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(taskId, agentName, stage, status, summary, JSON.stringify(details), durationMs);

  broadcastTaskEvent(taskId, {
    event: 'agent_execution',
    agentName,
    stage,
    status,
    summary,
    details,
    durationMs,
  });
}

function updateTaskProgress(
  taskId: number,
  stage: string,
  progress: number,
  status: 'running' | 'completed' | 'failed' = 'running',
  errorMessage: string | null = null,
  reportJson?: Record<string, unknown>
): void {
  const completedAt = status === 'completed' || status === 'failed' ? new Date().toISOString() : null;
  db.prepare(
    `UPDATE agent_tasks
     SET current_stage = ?, progress = ?, status = ?, error_message = ?,
         completed_at = COALESCE(?, completed_at),
         report_json = COALESCE(?, report_json)
     WHERE id = ?`
  ).run(
    stage,
    progress,
    status,
    errorMessage,
    completedAt,
    reportJson ? JSON.stringify(reportJson) : null,
    taskId
  );

  broadcastTaskEvent(taskId, {
    event: 'task_progress',
    stage,
    progress,
    status,
    errorMessage,
  });
}

/**
 * Central AI Orchestrator:
 * Prevents duplicate concurrent tasks, constructs an explicit multi-agent execution plan,
 * coordinates Repository -> Deployment -> Security/Bug Detection -> AI Debugger -> Code Review ->
 * Dependencies -> Test Gaps -> Architecture -> Release Risk -> Documentation, and stores evidence.
 */
export async function runProjectAnalysisPipeline(projectId: number, userId: number): Promise<number> {
  const project = db
    .prepare('SELECT * FROM projects WHERE id = ?')
    .get(projectId) as
    | { id: number; user_id: number; name: string; workspace_path: string; default_branch: string }
    | undefined;

  if (!project) {
    throw new Error('Project not found');
  }

  // Prevent duplicate concurrent full_analysis tasks on the same project
  const runningTask = db
    .prepare(`SELECT id FROM agent_tasks WHERE project_id = ? AND task_type = 'full_analysis' AND status = 'running'`)
    .get(projectId) as { id: number } | undefined;
  if (runningTask) {
    return runningTask.id;
  }

  const executionPlan = [
    { step: 1, agent: 'Repository Intelligence Agent', stage: 'Repository Connected' },
    { step: 2, agent: 'Deployment Intelligence Agent', stage: 'Project Analyzed' },
    { step: 3, agent: 'Bug Detection & DevSecOps Agents', stage: 'Errors Detected' },
    { step: 4, agent: 'AI Debugger Agent', stage: 'Root Cause Identified' },
    { step: 5, agent: 'AI Code Review Agent', stage: 'Code Review Completed' },
    { step: 6, agent: 'Dependency & Architecture Agents', stage: 'Architecture & Dependencies Mapped' },
    { step: 7, agent: 'AI Test Generation & Release Risk Agents', stage: 'Release Risk Assessed' },
    { step: 8, agent: 'Engineering Documentation Agent', stage: 'Documentation Synced' },
  ];

  const taskResult = db
    .prepare(
      `INSERT INTO agent_tasks (project_id, user_id, task_type, status, current_stage, progress, plan_json)
       VALUES (?, ?, 'full_analysis', 'running', 'Repository Connected', 5, ?)`
    )
    .run(projectId, userId, JSON.stringify(executionPlan));

  const taskId = Number(taskResult.lastInsertRowid);
  const llmConfig = getUserLLMConfig(userId);

  try {
    // Stage 1: Workspace Verification
    logExecution(
      taskId,
      'Central Orchestrator',
      'Repository Connected',
      'completed',
      `Initialized 8-step engineering plan for ${project.name}`,
      { workspacePath: project.workspace_path, plannedAgents: executionPlan.length },
      10
    );

    // Stage 2: Repository Intelligence
    updateTaskProgress(taskId, 'Project Analyzed', 20);
    const t0 = Date.now();
    const report = await analyzeProjectWorkspace(project.workspace_path);

    db.prepare(
      `UPDATE projects
       SET languages_json = ?, frameworks_json = ?, package_managers_json = ?,
           build_commands_json = ?, test_commands_json = ?, folder_summary_json = ?,
           dependencies_json = ?, status = 'analyzed', last_analyzed_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      JSON.stringify(report.languages),
      JSON.stringify(report.frameworks),
      JSON.stringify(report.packageManagers),
      JSON.stringify(report.buildCommands),
      JSON.stringify(report.testCommands),
      JSON.stringify(report.folderSummary),
      JSON.stringify(report.dependencies),
      projectId
    );

    logExecution(
      taskId,
      'Repository Intelligence Agent',
      'Project Analyzed',
      'completed',
      `Detected ${report.languages.join(', ') || 'Unknown'} (${report.folderSummary.totalFiles} files)`,
      {
        languages: report.languages,
        frameworks: report.frameworks,
        packageManagers: report.packageManagers,
      },
      Date.now() - t0
    );

    // Stage 3: Deployment Intelligence Agent
    const tDeploy = Date.now();
    const deployReport = analyzeDeploymentTargets(
      project.workspace_path,
      report.folderSummary.keyFiles,
      report.referencedEnvVars
    );

    db.prepare(
      `INSERT INTO deployment_configurations
        (project_id, provider, detected_providers_json, config_files_json, build_command,
         output_directory, runtime_info, required_env_vars_json, warnings_json, readiness_score, ambiguity_notes, analyzed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(project_id) DO UPDATE SET
         provider = excluded.provider,
         detected_providers_json = excluded.detected_providers_json,
         config_files_json = excluded.config_files_json,
         build_command = excluded.build_command,
         output_directory = excluded.output_directory,
         runtime_info = excluded.runtime_info,
         required_env_vars_json = excluded.required_env_vars_json,
         warnings_json = excluded.warnings_json,
         readiness_score = excluded.readiness_score,
         ambiguity_notes = excluded.ambiguity_notes,
         analyzed_at = datetime('now')`
    ).run(
      projectId,
      deployReport.primaryProvider,
      JSON.stringify(deployReport.detectedProviders),
      JSON.stringify(deployReport.configFiles),
      deployReport.buildCommand,
      deployReport.outputDirectory,
      deployReport.runtimeInfo,
      JSON.stringify(deployReport.requiredEnvVars),
      JSON.stringify(deployReport.warnings),
      deployReport.readinessScore,
      deployReport.ambiguityNotes
    );

    const deployRow = db
      .prepare('SELECT id FROM deployment_configurations WHERE project_id = ?')
      .get(projectId) as { id: number };
    db.prepare('DELETE FROM deployment_checks WHERE deployment_config_id = ?').run(deployRow.id);
    const insertCheck = db.prepare(
      `INSERT INTO deployment_checks (deployment_config_id, project_id, check_name, category, status, message, recommendation)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const chk of deployReport.checks) {
      insertCheck.run(deployRow.id, projectId, chk.checkName, chk.category, chk.status, chk.message, chk.recommendation);
    }

    logExecution(
      taskId,
      'Deployment Intelligence Agent',
      'Project Analyzed',
      'completed',
      `Deployment provider(s): ${deployReport.primaryProvider} (Readiness ${deployReport.readinessScore}/100)`,
      { providers: deployReport.detectedProviders, readinessScore: deployReport.readinessScore },
      Date.now() - tDeploy
    );

    // Stage 4: Bug Detection & DevSecOps Detection
    updateTaskProgress(taskId, 'Errors Detected', 40);
    const tErr = Date.now();
    db.prepare(`DELETE FROM detected_issues WHERE project_id = ? AND repair_status = 'open'`).run(projectId);

    const insertIssue = db.prepare(
      `INSERT INTO detected_issues
        (project_id, task_id, issue_code, title, category, severity, finding_certainty, file_path, line_number,
         error_message, root_cause, ai_explanation, suggested_solution, confidence, repair_status, verification_status, code_snippet)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 'pending', ?)`
    );

    const insertedIssueIds: number[] = [];
    for (const finding of report.findings) {
      const certainty =
        finding.category === 'syntax_error' ||
        finding.category === 'type_error' ||
        finding.ruleId.includes('secret') ||
        finding.ruleId.includes('shell') ||
        finding.ruleId.startsWith('ts-compiler-')
          ? 'confirmed'
          : 'potential';
      const res = insertIssue.run(
        projectId,
        taskId,
        finding.issueCode,
        finding.title,
        finding.category,
        finding.severity,
        certainty,
        finding.filePath,
        finding.lineNumber,
        finding.errorMessage,
        finding.rootCause,
        finding.aiExplanation,
        finding.suggestedSolution,
        finding.confidence,
        finding.codeSnippet
      );
      insertedIssueIds.push(Number(res.lastInsertRowid));
    }

    logExecution(
      taskId,
      'Bug Detection & DevSecOps Agent',
      'Errors Detected',
      'completed',
      `Identified ${report.findings.length} bug & security finding(s)`,
      { count: report.findings.length },
      Date.now() - tErr
    );

    // Stage 5: AI Debugger Root Cause Analysis
    updateTaskProgress(taskId, 'Root Cause Identified', 55);
    const tDebug = Date.now();
    let diagnosedCount = 0;

    for (let i = 0; i < Math.min(report.findings.length, 5); i++) {
      const finding = report.findings[i];
      const issueId = insertedIssueIds[i];
      let fileContent = '';
      if (finding.filePath) {
        try {
          const safe = resolveSafePath(project.workspace_path, finding.filePath);
          if (fs.existsSync(safe)) fileContent = fs.readFileSync(safe, 'utf8');
        } catch {
          fileContent = '';
        }
      }

      const diag = await diagnoseAndProposeRepair(
        {
          issueTitle: finding.title,
          category: finding.category,
          severity: finding.severity,
          errorMessage: finding.errorMessage,
          filePath: finding.filePath,
          fileContent,
          deterministicFallback: {
            rootCause: finding.rootCause,
            explanation: finding.aiExplanation,
            suggestedSolution: finding.suggestedSolution,
            confidence: finding.confidence,
            confidenceReason: 'Derived from deterministic AST & security rule matching.',
            proposedCode: finding.proposedCode,
            changeReason: finding.changeReason,
          },
        },
        llmConfig
      );

      db.prepare(
        `UPDATE detected_issues
         SET root_cause = ?, ai_explanation = ?, suggested_solution = ?, confidence = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(diag.rootCause, diag.explanation, diag.suggestedSolution, diag.confidence, issueId);

      diagnosedCount++;
    }

    logExecution(
      taskId,
      'Debugging Agent',
      'Root Cause Identified',
      'completed',
      `Diagnosed root causes for ${diagnosedCount} priority issue(s)`,
      { diagnosedCount },
      Date.now() - tDebug
    );

    // Stage 6: AI Code Review Agent
    updateTaskProgress(taskId, 'Code Review Completed', 68);
    const tRev = Date.now();
    const reviewRes = await runCodeReviewAgent(project.workspace_path, llmConfig);
    db.prepare(`DELETE FROM code_reviews WHERE project_id = ? AND status = 'open'`).run(projectId);
    const insertReview = db.prepare(
      `INSERT INTO code_reviews
        (project_id, task_id, file_path, line_number, rule_id, category, severity, title, description, recommendation, code_snippet)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const rf of reviewRes.findings) {
      insertReview.run(
        projectId,
        taskId,
        rf.filePath,
        rf.lineNumber,
        rf.ruleId,
        rf.category,
        rf.severity,
        rf.title,
        rf.description,
        rf.recommendation,
        rf.codeSnippet
      );
    }
    logExecution(
      taskId,
      'AI Code Review Agent',
      'Code Review Completed',
      'completed',
      `Reviewed ${reviewRes.filesReviewed} source file(s); flagged ${reviewRes.findings.length} quality/maintainability finding(s)`,
      { filesReviewed: reviewRes.filesReviewed, findings: reviewRes.findings.length, provider: reviewRes.providerUsed },
      Date.now() - tRev
    );

    // Stage 7: Dependency Intelligence & Architecture Intelligence Agents
    updateTaskProgress(taskId, 'Architecture & Dependencies Mapped', 80);
    const tDep = Date.now();
    const depReport = analyzeDependencyIntelligence(project.workspace_path, report.dependencies);
    db.prepare('DELETE FROM dependency_analyses WHERE project_id = ?').run(projectId);
    const insertDep = db.prepare(
      `INSERT INTO dependency_analyses
        (project_id, task_id, package_name, current_version, source_file, risk_level, advisory_id, issue_summary, upgrade_recommendation, upgrade_risk, is_outdated)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const item of depReport.items) {
      insertDep.run(
        projectId,
        taskId,
        item.packageName,
        item.currentVersion,
        item.sourceFile,
        item.riskLevel,
        item.advisoryId,
        item.issueSummary,
        item.upgradeRecommendation,
        item.upgradeRisk,
        item.isOutdated ? 1 : 0
      );
    }
    logExecution(
      taskId,
      'Dependency Intelligence Agent',
      'Dependencies Analyzed',
      'completed',
      depReport.summary,
      { lockfiles: depReport.lockfilesDetected, totalDeps: depReport.items.length },
      Date.now() - tDep
    );

    const tArch = Date.now();
    const archReport = analyzeProjectArchitecture(project.workspace_path, report.languages, report.frameworks);
    db.prepare(
      `INSERT INTO architecture_reports
        (project_id, task_id, summary, modules_json, api_endpoints_json, coupling_findings_json,
         scalability_risks_json, spof_findings_json, recommendations_json, mermaid_diagram, analyzed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(project_id) DO UPDATE SET
         task_id = excluded.task_id,
         summary = excluded.summary,
         modules_json = excluded.modules_json,
         api_endpoints_json = excluded.api_endpoints_json,
         coupling_findings_json = excluded.coupling_findings_json,
         scalability_risks_json = excluded.scalability_risks_json,
         spof_findings_json = excluded.spof_findings_json,
         recommendations_json = excluded.recommendations_json,
         mermaid_diagram = excluded.mermaid_diagram,
         analyzed_at = datetime('now')`
    ).run(
      projectId,
      taskId,
      archReport.summary,
      JSON.stringify(archReport.modules),
      JSON.stringify(archReport.apiEndpoints),
      JSON.stringify(archReport.couplingFindings),
      JSON.stringify(archReport.scalabilityRisks),
      JSON.stringify(archReport.spofFindings),
      JSON.stringify(archReport.recommendations),
      archReport.mermaidDiagram
    );
    logExecution(
      taskId,
      'Architecture Intelligence Agent',
      'Architecture Mapped',
      'completed',
      archReport.summary,
      { modules: archReport.modules.length, endpoints: archReport.apiEndpoints.length },
      Date.now() - tArch
    );

    // Stage 8: Test Generation Candidates, Release Risk Assessment & Overview Doc
    updateTaskProgress(taskId, 'Release Risk Assessed', 92);
    const tTest = Date.now();
    const existingGenCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM generated_tests WHERE project_id = ?').get(projectId) as { cnt: number }
    ).cnt;
    let generatedTestCount = 0;
    let coverageGapsCount = 0;
    if (existingGenCount === 0) {
      const testCandidates = await generateTestsForWorkspace(project.workspace_path, llmConfig);
      coverageGapsCount = testCandidates.coverageGaps.length;
      const insertTest = db.prepare(
        `INSERT INTO generated_tests
          (project_id, task_id, target_file, test_file_path, test_framework, test_type, test_code, edge_cases_json, provider_used, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'generated')`
      );
      for (const tc of testCandidates.tests) {
        insertTest.run(
          projectId,
          taskId,
          tc.targetFile,
          tc.testFilePath,
          tc.testFramework,
          tc.testType,
          tc.testCode,
          JSON.stringify(tc.edgeCases),
          tc.providerUsed
        );
        generatedTestCount++;
      }
    }
    logExecution(
      taskId,
      'AI Test Generation Agent',
      'Test Coverage Audited',
      'completed',
      `Prepared ${generatedTestCount} new test suite candidate(s); ${coverageGapsCount} uncovered source module(s) identified`,
      { generatedTestCount, coverageGapsCount },
      Date.now() - tTest
    );

    const tRisk = Date.now();
    const riskReport = await assessReleaseRisk(projectId, project.default_branch);
    db.prepare(
      `INSERT INTO release_assessments
        (project_id, task_id, release_ref, risk_score, risk_level, factors_json, recommendation, verification_required, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      projectId,
      taskId,
      riskReport.releaseRef,
      riskReport.riskScore,
      riskReport.riskLevel,
      JSON.stringify(riskReport.factors),
      riskReport.recommendation,
      riskReport.verificationRequired ? 1 : 0,
      userId
    );
    logExecution(
      taskId,
      'Release Risk Intelligence Agent',
      'Release Risk Assessed',
      'completed',
      `Release risk score: ${riskReport.riskScore}/100 (${riskReport.riskLevel}) across ${riskReport.factors.length} factor(s)`,
      { riskScore: riskReport.riskScore, riskLevel: riskReport.riskLevel },
      Date.now() - tRisk
    );

    const tDoc = Date.now();
    const overviewDoc = await generateDocumentationArtifact(projectId, 'overview', llmConfig);
    db.prepare(
      `INSERT INTO documentation_artifacts (project_id, task_id, doc_type, title, content_markdown, provider_used, updated_at)
       VALUES (?, ?, 'overview', ?, ?, ?, datetime('now'))
       ON CONFLICT(project_id, doc_type) DO UPDATE SET
         task_id = excluded.task_id,
         title = excluded.title,
         content_markdown = excluded.content_markdown,
         provider_used = excluded.provider_used,
         updated_at = datetime('now')`
    ).run(projectId, taskId, overviewDoc.title, overviewDoc.markdown, overviewDoc.providerUsed);
    logExecution(
      taskId,
      'Engineering Documentation Agent',
      'Documentation Synced',
      'completed',
      `Updated overview documentation via ${overviewDoc.providerUsed}`,
      { docType: 'overview' },
      Date.now() - tDoc
    );

    const finalReport = {
      projectId,
      projectName: project.name,
      languages: report.languages,
      frameworks: report.frameworks,
      issuesDetected: report.findings.length,
      codeReviewFindings: reviewRes.findings.length,
      dependencyRisks: depReport.items.filter((d) => d.riskLevel !== 'None').length,
      apiEndpointsExtracted: archReport.apiEndpoints.length,
      deploymentReadiness: deployReport.readinessScore,
      releaseRiskScore: riskReport.riskScore,
      releaseRiskLevel: riskReport.riskLevel,
    };

    db.prepare(
      `INSERT INTO notifications (user_id, title, message, severity, link)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      userId,
      `Engineering intelligence complete: ${project.name}`,
      `${report.findings.length} bug/security issue(s), ${reviewRes.findings.length} code review note(s), Release Risk ${riskReport.riskScore}/100 (${riskReport.riskLevel}).`,
      report.findings.some((f) => f.severity === 'Critical') ? 'warning' : 'info',
      `/errors?projectId=${projectId}`
    );

    updateTaskProgress(taskId, 'Verification Completed', 100, 'completed', null, finalReport);
    recordAuditLog(userId, 'project.analyze', 'project', projectId, {
      taskId,
      ...finalReport,
    });

    return taskId;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Analysis pipeline failed';
    logExecution(taskId, 'Central Orchestrator', 'Failed', 'failed', message, {}, 0);
    updateTaskProgress(taskId, 'Failed', 100, 'failed', message);
    throw err;
  }
}

/**
 * Generates an autonomous repair proposal (diff + branch) for a detected issue.
 * Does NOT apply changes directly to the production branch — requires explicit human approval.
 */
export async function generateRepairProposalForIssue(issueId: number, userId: number): Promise<number> {
  const issue = db
    .prepare(
      `SELECT d.*, p.workspace_path, p.name AS project_name
       FROM detected_issues d
       JOIN projects p ON p.id = d.project_id
       WHERE d.id = ?`
    )
    .get(issueId) as
    | {
        id: number;
        project_id: number;
        issue_code: string;
        title: string;
        category: string;
        severity: string;
        file_path: string | null;
        error_message: string;
        root_cause: string;
        ai_explanation: string;
        suggested_solution: string;
        workspace_path: string;
        project_name: string;
      }
    | undefined;

  if (!issue) {
    throw new Error('Issue not found');
  }

  const maxAttempts = Number(process.env.MAX_REPAIR_ATTEMPTS || 3);
  const existingCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM repair_suggestions WHERE issue_id = ?').get(issueId) as { cnt: number }
  ).cnt;
  if (existingCount >= maxAttempts * 2) {
    throw new Error(`Maximum repair proposal limit reached for issue #${issueId}`);
  }

  const taskResult = db
    .prepare(
      `INSERT INTO agent_tasks (project_id, user_id, task_type, status, current_stage, progress)
       VALUES (?, ?, 'repair_generation', 'running', 'Repair Generated', 40)`
    )
    .run(issue.project_id, userId);
  const taskId = Number(taskResult.lastInsertRowid);

  let originalContent = '';
  if (issue.file_path) {
    const absFile = resolveSafePath(issue.workspace_path, issue.file_path);
    if (fs.existsSync(absFile)) {
      originalContent = fs.readFileSync(absFile, 'utf8');
    }
  }

  const report = await analyzeProjectWorkspace(issue.workspace_path);
  const matchingFinding = report.findings.find(
    (f) => f.issueCode === issue.issue_code || (f.filePath === issue.file_path && f.title === issue.title)
  );

  const llmConfig = getUserLLMConfig(userId);
  const diag = await diagnoseAndProposeRepair(
    {
      issueTitle: issue.title,
      category: issue.category,
      severity: issue.severity,
      errorMessage: issue.error_message,
      filePath: issue.file_path,
      fileContent: originalContent,
      deterministicFallback: {
        rootCause: issue.root_cause || issue.error_message,
        explanation: issue.ai_explanation || issue.error_message,
        suggestedSolution: issue.suggested_solution,
        confidence: matchingFinding?.confidence ?? 80,
        confidenceReason: matchingFinding
          ? `Deterministic repair rule (${matchingFinding.ruleId}) + static context verified.`
          : 'Structured static analysis.',
        proposedCode: matchingFinding?.proposedCode ?? null,
        changeReason: matchingFinding?.changeReason ?? issue.suggested_solution,
      },
    },
    llmConfig
  );

  const branchName = `deploymind/fix-${issue.id}-${Date.now().toString().slice(-5)}`;
  const targetFile = issue.file_path || 'REMEDIATION_NOTES.md';
  const hasAutomatedPatch = diag.proposedCode !== null && diag.proposedCode !== originalContent;
  // Never corrupt source files (.ts, .js, .json, etc.) by appending `#` comments when no real patch exists.
  const guidanceFile = hasAutomatedPatch ? targetFile : `DEPLOYMIND_REMEDIATION_${issue.id}.md`;
  const guidanceOriginal = hasAutomatedPatch ? originalContent : '';
  const proposedContent = hasAutomatedPatch
    ? diag.proposedCode!
    : [
        `# DeployMind Remediation Guidance (${issue.issue_code})`,
        '',
        `- **Target File**: \`${targetFile}\``,
        `- **Issue**: ${issue.title}`,
        `- **Severity**: ${issue.severity}`,
        '',
        '## Root Cause',
        diag.rootCause,
        '',
        '## Suggested Fix',
        diag.suggestedSolution,
        '',
        '> Automated code patch was not generated safely for this issue. Apply the recommended change manually or via AI review.',
        '',
      ].join('\n');
  const diffText = createUnifiedDiff(guidanceFile, guidanceOriginal, proposedContent);

  const repairInsert = db
    .prepare(
      `INSERT INTO repair_suggestions
        (issue_id, project_id, task_id, branch_name, summary, explanation, confidence, confidence_reason, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
    )
    .run(
      issue.id,
      issue.project_id,
      taskId,
      branchName,
      `Fix: ${issue.title}`,
      `${diag.explanation}\n\nProvider: ${diag.providerUsed} (${diag.modelUsed})`,
      diag.confidence,
      diag.confidenceReason
    );
  const repairId = Number(repairInsert.lastInsertRowid);

  db.prepare(
    `INSERT INTO repair_files (repair_id, file_path, original_content, proposed_content, diff_text, change_reason)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(repairId, guidanceFile, guidanceOriginal, proposedContent, diffText, diag.changeReason);

  db.prepare(`UPDATE detected_issues SET repair_status = 'proposed', updated_at = datetime('now') WHERE id = ?`).run(
    issue.id
  );

  logExecution(
    taskId,
    'Autonomous Repair Agent',
    'Repair Generated',
    'completed',
    `Generated patch for ${targetFile} on proposed branch ${branchName} (awaiting human approval)`,
    { repairId, branchName, confidence: diag.confidence, provider: diag.providerUsed },
    180
  );
  updateTaskProgress(taskId, 'Repair Generated', 100, 'completed');

  recordAuditLog(userId, 'repair.propose', 'repair', repairId, { issueId: issue.id, branchName });
  return repairId;
}

/**
 * Applies an approved repair to an isolated git branch and runs Verification Agent checks.
 * Rejects the repair automatically if verification introduces new failures or fails tests.
 */
export async function approveAndVerifyRepair(repairId: number, userId: number): Promise<{
  repairId: number;
  branchName: string;
  commitSha: string | null;
  status: string;
  allPassed: boolean;
  verificationResults: Array<Record<string, unknown>>;
}> {
  const repair = db
    .prepare(
      `SELECT r.*, p.workspace_path, p.name AS project_name, p.default_branch
       FROM repair_suggestions r
       JOIN projects p ON p.id = r.project_id
       WHERE r.id = ?`
    )
    .get(repairId) as
    | {
        id: number;
        issue_id: number;
        project_id: number;
        branch_name: string;
        summary: string;
        workspace_path: string;
        project_name: string;
        default_branch: string;
      }
    | undefined;

  if (!repair) {
    throw new Error('Repair suggestion not found');
  }

  const files = db
    .prepare('SELECT * FROM repair_files WHERE repair_id = ?')
    .all(repairId) as Array<{ file_path: string; original_content: string; proposed_content: string }>;

  if (files.length === 0) {
    throw new Error('No repair files attached to this suggestion');
  }

  const taskResult = db
    .prepare(
      `INSERT INTO agent_tasks (project_id, user_id, task_type, status, current_stage, progress)
       VALUES (?, ?, 'repair_verification', 'running', 'Tests Executed', 35)`
    )
    .run(repair.project_id, userId);
  const taskId = Number(taskResult.lastInsertRowid);

  // Count baseline issues before repair
  const beforeReport = await analyzeProjectWorkspace(repair.workspace_path);
  const issuesBefore = beforeReport.findings.length;

  const commitRes = await commitRepairToBranch(
    repair.workspace_path,
    repair.branch_name,
    files.map((f) => ({ filePath: f.file_path, proposedContent: f.proposed_content })),
    `[DeployMind] ${repair.summary}`,
    repair.default_branch || 'main'
  );

  if (commitRes.error || !commitRes.commitSha) {
    const errMsg = commitRes.error || 'Failed to isolate repair commit on a branch';
    logExecution(taskId, 'Verification Agent', 'Failed', 'failed', errMsg, {}, 0);
    updateTaskProgress(taskId, 'Failed', 100, 'failed', errMsg);
    throw new Error(errMsg);
  }

  // Run Verification Agent allowlisted checks
  const verifications = await runIsolatedVerification(
    repair.workspace_path,
    files.map((f) => f.file_path)
  );
  const afterReport = await analyzeProjectWorkspace(repair.workspace_path);
  const issuesAfter = afterReport.findings.length;

  const anySkipped = verifications.some((v) => !v.executed);
  const commandsPassed = verifications.every((v) => v.executed && v.passed);
  const noRegression = issuesAfter <= issuesBefore;
  const allPassed = commandsPassed && noRegression;

  const insertVerif = db.prepare(
    `INSERT INTO verification_results
      (repair_id, project_id, command, exit_code, passed, stdout_redacted, stderr_redacted,
       duration_ms, issues_before, issues_after, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const v of verifications) {
    const note = !v.executed
      ? 'Not executed: isolated runtime verification was unavailable or skipped.'
      : noRegression
      ? 'Issue count did not regress.'
      : 'Rejected: new issues introduced after patch.';
    insertVerif.run(
      repairId,
      repair.project_id,
      v.command,
      v.exitCode,
      v.executed && v.passed ? 1 : 0,
      v.stdout,
      v.stderr,
      v.durationMs,
      issuesBefore,
      issuesAfter,
      note
    );
  }

  logExecution(
    taskId,
    'Verification Agent',
    'Tests Executed',
    allPassed ? 'completed' : 'failed',
    allPassed
      ? `Verification passed on branch ${repair.branch_name} (issues: ${issuesBefore} -> ${issuesAfter})`
      : anySkipped
      ? `Verification incomplete (untrusted script execution disabled or no suite ran; issues: ${issuesBefore} -> ${issuesAfter})`
      : `Verification failed or introduced regression (issues: ${issuesBefore} -> ${issuesAfter})`,
    { commitSha: commitRes.commitSha, issuesBefore, issuesAfter, anySkipped },
    verifications.reduce((acc, v) => acc + v.durationMs, 0)
  );

  const newStatus = allPassed ? 'verified' : anySkipped && noRegression ? 'unverified' : 'rejected';
  const issueRepairStatus = allPassed ? 'repaired' : anySkipped && noRegression ? 'proposed' : 'open';
  const issueVerifStatus = allPassed ? 'passed' : anySkipped && noRegression ? 'skipped' : 'failed';

  db.prepare(
    `UPDATE repair_suggestions
     SET status = ?, commit_sha = ?, approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`
  ).run(newStatus, commitRes.commitSha, userId, repairId);

  db.prepare(
    `UPDATE detected_issues
     SET repair_status = ?, verification_status = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(issueRepairStatus, issueVerifStatus, repair.issue_id);

  // If patch failed verification or caused a regression, roll back git branch and file contents cleanly
  if (newStatus === 'rejected') {
    const baseBranch = commitRes.baseBranch || repair.default_branch || 'main';
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);
    const gitEnv = {
      PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
      GIT_AUTHOR_NAME: 'DeployMind Agent',
      GIT_AUTHOR_EMAIL: 'agent@deploymind.local',
      GIT_COMMITTER_NAME: 'DeployMind Agent',
      GIT_COMMITTER_EMAIL: 'agent@deploymind.local',
    };

    const gitDir = path.join(repair.workspace_path, '.git');

    if (fs.existsSync(gitDir)) {
      try {
        await execFileAsync('git', ['checkout', '-f', baseBranch], {
          cwd: repair.workspace_path,
          env: gitEnv,
        });
        await execFileAsync('git', ['reset', '--hard', baseBranch], {
          cwd: repair.workspace_path,
          env: gitEnv,
        });
      } catch (error) {
        console.error('Git rollback failed:', error);
        throw new Error('Repair rollback failed; workspace requires recovery.');
      }
    }

    for (const f of files) {
      const abs = resolveSafePath(repair.workspace_path, f.file_path);
      if (f.original_content === null || f.original_content === undefined) {
        if (fs.existsSync(abs)) {
          fs.unlinkSync(abs);
        }
      } else if (!fs.existsSync(gitDir)) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, f.original_content, 'utf8');
      }
    }

    // Confirm tracked working tree is clean (ignoring untracked cache dirs like __pycache__).
    if (fs.existsSync(gitDir)) {
      const { stdout } = await execFileAsync(
        'git',
        ['status', '--porcelain', '--untracked-files=no'],
        { cwd: repair.workspace_path, env: gitEnv }
      );

      if (stdout.trim()) {
        throw new Error(`Rollback incomplete; remaining Git changes: ${stdout.trim()}`);
      }
    }
  }

  updateTaskProgress(
    taskId,
    'Verification Completed',
    100,
    allPassed ? 'completed' : 'failed'
  );

  recordAuditLog(userId, 'repair.approve_verify', 'repair', repairId, {
    allPassed,
    branchName: repair.branch_name,
    commitSha: commitRes.commitSha,
  });

  const savedVerifs = db
    .prepare(
      'SELECT * FROM verification_results WHERE repair_id = ? ORDER BY id DESC'
    )
    .all(repairId) as Array<Record<string, unknown>>;

  return {
    repairId,
    branchName: repair.branch_name,
    commitSha: commitRes.commitSha,
    status: newStatus,
    allPassed,
    verificationResults: savedVerifs,
  };
}
