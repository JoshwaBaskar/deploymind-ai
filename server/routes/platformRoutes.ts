import type { Request, Response, Router } from 'express';
import fs from 'node:fs';
import {
  analyzeDeploymentLogs,
  analyzeProjectArchitecture,
  assessReleaseRisk,
} from '../agents/architectureAndRisk.ts';
import {
  analyzeLogAndStackTrace,
  generateTestsForWorkspace,
  runCodeReviewAgent,
  runGeneratedTestInSandbox,
} from '../agents/codeReviewAndTesting.ts';
import { AGENT_REGISTRY, getUserLLMConfig } from '../agents/orchestrator.ts';
import {
  generateDocumentationArtifact,
  investigateReliabilityIncident,
  type DocArtifactType,
} from '../agents/reliabilityAndDocs.ts';
import { analyzeDependencyIntelligence } from '../agents/securityAndDependencies.ts';
import { analyzeProjectWorkspace } from '../analyzers/projectAnalyzer.ts';
import { db } from '../db/database.ts';
import {
  accessibleProjectsClause,
  assertProjectAccess,
  type AuthenticatedRequest,
  recordAuditLog,
  requireAuth,
} from '../security/auth.ts';

const VALID_DOC_TYPES: DocArtifactType[] = ['overview', 'api', 'setup', 'architecture', 'release_notes'];

function parsePositiveIntId(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) {
    return null;
  }
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function registerPlatformRoutes(router: Router): void {
  const accessClause = accessibleProjectsClause('p');

  // ==========================================================================
  // 14-Agent Registry
  // ==========================================================================
  router.get('/agents/registry', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const tasksCount = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM agent_tasks t JOIN projects p ON p.id = t.project_id WHERE ${accessClause}`)
        .get(userId, userId, userId) as { cnt: number }
    ).cnt;
    const execCount = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM agent_executions e
           JOIN agent_tasks t ON t.id = e.task_id
           JOIN projects p ON p.id = t.project_id
           WHERE ${accessClause}`
        )
        .get(userId, userId, userId) as { cnt: number }
    ).cnt;

    res.json({
      agents: AGENT_REGISTRY,
      stats: {
        registeredAgents: AGENT_REGISTRY.length,
        totalTasks: tasksCount,
        totalExecutions: execCount,
      },
    });
  });

  // ==========================================================================
  // Agent 2 & 3: AI Code Review & Log/Stack-Trace Debugging
  // ==========================================================================
  router.get('/code-reviews', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const rawProjectId = req.query.projectId;
    if (rawProjectId !== undefined && rawProjectId !== '') {
      const projectId = parsePositiveIntId(rawProjectId);
      if (!projectId) {
        res.status(400).json({ error: 'Invalid projectId query parameter' });
        return;
      }
      if (!assertProjectAccess(projectId, userId, 'read', res)) return;
      const reviews = db
        .prepare(
          `SELECT cr.*, p.name AS project_name
           FROM code_reviews cr
           JOIN projects p ON p.id = cr.project_id
           WHERE cr.project_id = ?
           ORDER BY cr.id DESC`
        )
        .all(projectId);
      res.json({ reviews });
      return;
    }

    const reviews = db
      .prepare(
        `SELECT cr.*, p.name AS project_name
         FROM code_reviews cr
         JOIN projects p ON p.id = cr.project_id
         WHERE ${accessClause}
         ORDER BY cr.id DESC LIMIT 200`
      )
      .all(userId, userId, userId);
    res.json({ reviews });
  });

  router.post('/projects/:id/code-review', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const projectId = Number(req.params.id);
      const userId = req.user!.id;
      if (!assertProjectAccess(projectId, userId, 'write', res)) return;

      const project = db
        .prepare('SELECT id, name, workspace_path FROM projects WHERE id = ?')
        .get(projectId) as { id: number; name: string; workspace_path: string } | undefined;
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const llmConfig = getUserLLMConfig(userId);
      const result = await runCodeReviewAgent(project.workspace_path, llmConfig);

      db.prepare(`DELETE FROM code_reviews WHERE project_id = ? AND status = 'open'`).run(projectId);
      const insert = db.prepare(
        `INSERT INTO code_reviews
          (project_id, file_path, line_number, rule_id, category, severity, title, description, recommendation, code_snippet)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const rf of result.findings) {
        insert.run(
          projectId,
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

      recordAuditLog(userId, 'code_review.run', 'project', projectId, {
        filesReviewed: result.filesReviewed,
        findings: result.findings.length,
        provider: result.providerUsed,
      }, req.ip);

      const reviews = db
        .prepare(
          `SELECT cr.*, p.name AS project_name
           FROM code_reviews cr JOIN projects p ON p.id = cr.project_id
           WHERE cr.project_id = ? ORDER BY cr.id DESC`
        )
        .all(projectId);
      res.json({ reviews, filesReviewed: result.filesReviewed, providerUsed: result.providerUsed });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Code review failed' });
    }
  });

  router.patch('/code-reviews/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const reviewId = parsePositiveIntId(req.params.id);
    if (!reviewId) {
      res.status(400).json({ error: 'Invalid code review ID' });
      return;
    }
    const { status } = (req.body || {}) as { status?: string };
    if (!status || !['open', 'acknowledged', 'resolved'].includes(status)) {
      res.status(400).json({ error: 'status must be open, acknowledged, or resolved' });
      return;
    }

    const row = db
      .prepare('SELECT id, project_id FROM code_reviews WHERE id = ?')
      .get(reviewId) as { id: number; project_id: number } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Code review finding not found' });
      return;
    }
    if (!assertProjectAccess(row.project_id, req.user!.id, 'write', res)) return;

    db.prepare(
      `UPDATE code_reviews SET status = ?, reviewed_by = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(status, req.user!.id, reviewId);
    recordAuditLog(req.user!.id, 'code_review.update_status', 'code_review', reviewId, { status }, req.ip);

    const updated = db.prepare('SELECT * FROM code_reviews WHERE id = ?').get(reviewId);
    res.json({ review: updated });
  });

  router.post('/projects/:id/debug-logs', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const projectId = Number(req.params.id);
      const userId = req.user!.id;
      if (!assertProjectAccess(projectId, userId, 'write', res)) return;

      const { logs } = (req.body || {}) as { logs?: string };
      if (!logs || !logs.trim()) {
        res.status(400).json({ error: 'Log or stack trace text is required' });
        return;
      }

      const project = db
        .prepare('SELECT id, workspace_path FROM projects WHERE id = ?')
        .get(projectId) as { id: number; workspace_path: string } | undefined;
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const llmConfig = getUserLLMConfig(userId);
      const diagnosis = await analyzeLogAndStackTrace(project.workspace_path, logs, llmConfig);
      recordAuditLog(userId, 'debugger.analyze_logs', 'project', projectId, {
        matchedFiles: diagnosis.matchedFiles.length,
        certainty: diagnosis.certainty,
      }, req.ip);
      res.json({ diagnosis });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Log debugging failed' });
    }
  });

  // ==========================================================================
  // Agent 5: AI Test Generation & Sandboxed Test Execution
  // ==========================================================================
  router.get('/tests', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const rawProjectId = req.query.projectId;
    if (rawProjectId !== undefined && rawProjectId !== '') {
      const projectId = parsePositiveIntId(rawProjectId);
      if (!projectId) {
        res.status(400).json({ error: 'Invalid projectId query parameter' });
        return;
      }
      if (!assertProjectAccess(projectId, userId, 'read', res)) return;
      const tests = db
        .prepare(
          `SELECT gt.*, p.name AS project_name
           FROM generated_tests gt JOIN projects p ON p.id = gt.project_id
           WHERE gt.project_id = ? ORDER BY gt.id DESC`
        )
        .all(projectId);
      res.json({ tests });
      return;
    }

    const tests = db
      .prepare(
        `SELECT gt.*, p.name AS project_name
         FROM generated_tests gt JOIN projects p ON p.id = gt.project_id
         WHERE ${accessClause} ORDER BY gt.id DESC LIMIT 150`
      )
      .all(userId, userId, userId);
    res.json({ tests });
  });

  router.post('/projects/:id/tests/generate', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const projectId = Number(req.params.id);
      const userId = req.user!.id;
      if (!assertProjectAccess(projectId, userId, 'write', res)) return;

      const project = db
        .prepare('SELECT id, workspace_path FROM projects WHERE id = ?')
        .get(projectId) as { id: number; workspace_path: string } | undefined;
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const { targetFile, issueId } = (req.body || {}) as { targetFile?: string; issueId?: number };
      let issueTitle: string | undefined;
      if (issueId) {
        const issueRow = db
          .prepare('SELECT title FROM detected_issues WHERE id = ? AND project_id = ?')
          .get(issueId, projectId) as { title: string } | undefined;
        issueTitle = issueRow?.title;
      }

      const llmConfig = getUserLLMConfig(userId);
      const gen = await generateTestsForWorkspace(project.workspace_path, llmConfig, {
        targetFile,
        issueTitle,
        issueId,
      });

      const insert = db.prepare(
        `INSERT INTO generated_tests
          (project_id, issue_id, target_file, test_file_path, test_framework, test_type, test_code, edge_cases_json, provider_used, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'generated')`
      );
      const insertedIds: number[] = [];
      for (const tc of gen.tests) {
        const resInsert = insert.run(
          projectId,
          issueId ?? null,
          tc.targetFile,
          tc.testFilePath,
          tc.testFramework,
          tc.testType,
          tc.testCode,
          JSON.stringify(tc.edgeCases),
          tc.providerUsed
        );
        insertedIds.push(Number(resInsert.lastInsertRowid));
      }

      recordAuditLog(userId, 'tests.generate', 'project', projectId, {
        count: insertedIds.length,
        coverageGaps: gen.coverageGaps.length,
      }, req.ip);

      const tests = db
        .prepare(
          `SELECT gt.*, p.name AS project_name
           FROM generated_tests gt JOIN projects p ON p.id = gt.project_id
           WHERE gt.project_id = ? ORDER BY gt.id DESC`
        )
        .all(projectId);
      res.status(201).json({ tests, generatedCount: insertedIds.length, coverageGaps: gen.coverageGaps });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Test generation failed';
      const status =
        msg.includes('Path traversal') || msg.includes('Target source file not found') ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  router.post('/tests/:id/run', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const testId = parsePositiveIntId(req.params.id);
      if (!testId) {
        res.status(400).json({ error: 'Invalid test ID' });
        return;
      }
      const userId = req.user!.id;
      const testRow = db
        .prepare(
          `SELECT gt.*, p.workspace_path
           FROM generated_tests gt JOIN projects p ON p.id = gt.project_id
           WHERE gt.id = ?`
        )
        .get(testId) as
        | {
            id: number;
            project_id: number;
            test_file_path: string;
            test_framework: string;
            test_code: string;
            workspace_path: string;
          }
        | undefined;
      if (!testRow) {
        res.status(404).json({ error: 'Generated test not found' });
        return;
      }
      if (!assertProjectAccess(testRow.project_id, userId, 'write', res)) return;

      const execRes = await runGeneratedTestInSandbox({
        workspacePath: testRow.workspace_path,
        testFilePath: testRow.test_file_path,
        testFramework: testRow.test_framework,
        testCode: testRow.test_code,
      });

      const status = !execRes.executed ? 'generated' : execRes.passed ? 'passed' : 'failed';
      db.prepare(
        `UPDATE generated_tests
         SET status = ?, execution_output = ?, duration_ms = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(status, execRes.output, execRes.durationMs, testId);

      recordAuditLog(userId, 'tests.run', 'generated_test', testId, {
        passed: execRes.passed,
        executed: execRes.executed,
        durationMs: execRes.durationMs,
      }, req.ip);

      const updated = db
        .prepare(
          `SELECT gt.*, p.name AS project_name
           FROM generated_tests gt JOIN projects p ON p.id = gt.project_id
           WHERE gt.id = ?`
        )
        .get(testId);
      res.json({ test: updated, execution: execRes });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Test execution failed' });
    }
  });

  // ==========================================================================
  // Agent 8: Dependency Intelligence
  // ==========================================================================
  router.get('/dependencies', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const rawProjectId = req.query.projectId;
    if (rawProjectId !== undefined && rawProjectId !== '') {
      const projectId = parsePositiveIntId(rawProjectId);
      if (!projectId) {
        res.status(400).json({ error: 'Invalid projectId query parameter' });
        return;
      }
      if (!assertProjectAccess(projectId, userId, 'read', res)) return;
      const dependencies = db
        .prepare(
          `SELECT da.*, p.name AS project_name
           FROM dependency_analyses da JOIN projects p ON p.id = da.project_id
           WHERE da.project_id = ? ORDER BY da.id DESC`
        )
        .all(projectId);
      res.json({ dependencies });
      return;
    }

    const dependencies = db
      .prepare(
        `SELECT da.*, p.name AS project_name
         FROM dependency_analyses da JOIN projects p ON p.id = da.project_id
         WHERE ${accessClause} ORDER BY da.id DESC LIMIT 300`
      )
      .all(userId, userId, userId);
    res.json({ dependencies });
  });

  router.post('/projects/:id/dependencies/analyze', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const projectId = Number(req.params.id);
      const userId = req.user!.id;
      if (!assertProjectAccess(projectId, userId, 'write', res)) return;

      const project = db
        .prepare('SELECT id, workspace_path FROM projects WHERE id = ?')
        .get(projectId) as { id: number; workspace_path: string } | undefined;
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const workspaceReport = await analyzeProjectWorkspace(project.workspace_path);
      const depReport = analyzeDependencyIntelligence(project.workspace_path, workspaceReport.dependencies);

      db.prepare('DELETE FROM dependency_analyses WHERE project_id = ?').run(projectId);
      const insert = db.prepare(
        `INSERT INTO dependency_analyses
          (project_id, package_name, current_version, source_file, risk_level, advisory_id, issue_summary, upgrade_recommendation, upgrade_risk, is_outdated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const item of depReport.items) {
        insert.run(
          projectId,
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

      recordAuditLog(userId, 'dependencies.analyze', 'project', projectId, {
        totalDeps: depReport.items.length,
        lockfilePresent: depReport.lockfilePresent,
      }, req.ip);

      const dependencies = db
        .prepare(
          `SELECT da.*, p.name AS project_name
           FROM dependency_analyses da JOIN projects p ON p.id = da.project_id
           WHERE da.project_id = ? ORDER BY da.id DESC`
        )
        .all(projectId);
      res.json({
        dependencies,
        summary: depReport.summary,
        lockfilePresent: depReport.lockfilePresent,
        lockfilesDetected: depReport.lockfilesDetected,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Dependency analysis failed' });
    }
  });

  // ==========================================================================
  // Agent 9: Architecture Intelligence
  // ==========================================================================
  router.get('/architecture', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const reports = db
      .prepare(
        `SELECT ar.*, p.name AS project_name, p.languages_json, p.frameworks_json
         FROM architecture_reports ar JOIN projects p ON p.id = ar.project_id
         WHERE ${accessClause} ORDER BY ar.analyzed_at DESC`
      )
      .all(userId, userId, userId);
    res.json({ reports });
  });

  router.get('/projects/:id/architecture', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.id);
    if (!assertProjectAccess(projectId, req.user!.id, 'read', res)) return;
    const report = db
      .prepare(
        `SELECT ar.*, p.name AS project_name
         FROM architecture_reports ar JOIN projects p ON p.id = ar.project_id
         WHERE ar.project_id = ?`
      )
      .get(projectId);
    res.json({ report: report || null });
  });

  router.post('/projects/:id/architecture/analyze', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.id);
    const userId = req.user!.id;
    if (!assertProjectAccess(projectId, userId, 'write', res)) return;

    const project = db
      .prepare('SELECT id, workspace_path, languages_json, frameworks_json FROM projects WHERE id = ?')
      .get(projectId) as
      | { id: number; workspace_path: string; languages_json: string; frameworks_json: string }
      | undefined;
    if (!project || !fs.existsSync(project.workspace_path)) {
      res.status(404).json({ error: 'Project workspace not found' });
      return;
    }

    const langs = safeJson<string[]>(project.languages_json, []);
    const frameworks = safeJson<string[]>(project.frameworks_json, []);
    const archReport = analyzeProjectArchitecture(project.workspace_path, langs, frameworks);

    db.prepare(
      `INSERT INTO architecture_reports
        (project_id, summary, modules_json, api_endpoints_json, coupling_findings_json,
         scalability_risks_json, spof_findings_json, recommendations_json, mermaid_diagram, analyzed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(project_id) DO UPDATE SET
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
      archReport.summary,
      JSON.stringify(archReport.modules),
      JSON.stringify(archReport.apiEndpoints),
      JSON.stringify(archReport.couplingFindings),
      JSON.stringify(archReport.scalabilityRisks),
      JSON.stringify(archReport.spofFindings),
      JSON.stringify(archReport.recommendations),
      archReport.mermaidDiagram
    );

    recordAuditLog(userId, 'architecture.analyze', 'project', projectId, {
      modules: archReport.modules.length,
      endpoints: archReport.apiEndpoints.length,
    }, req.ip);

    const saved = db
      .prepare(
        `SELECT ar.*, p.name AS project_name
         FROM architecture_reports ar JOIN projects p ON p.id = ar.project_id
         WHERE ar.project_id = ?`
      )
      .get(projectId);
    res.json({ report: saved });
  });

  // ==========================================================================
  // Agent 10 Log Extension & Agent 11: Release Risk Intelligence
  // ==========================================================================
  router.post('/projects/:id/deployment/analyze-logs', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.id);
    if (!assertProjectAccess(projectId, req.user!.id, 'write', res)) return;
    const { logs } = (req.body || {}) as { logs?: string };
    if (!logs || !logs.trim()) {
      res.status(400).json({ error: 'Deployment log output is required' });
      return;
    }
    const analysis = analyzeDeploymentLogs(logs);
    recordAuditLog(req.user!.id, 'deployment.analyze_logs', 'project', projectId, {
      matches: analysis.detectedIssues.length,
    }, req.ip);
    res.json(analysis);
  });

  router.get('/release-risk', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const rawProjectId = req.query.projectId;
    if (rawProjectId !== undefined && rawProjectId !== '') {
      const projectId = parsePositiveIntId(rawProjectId);
      if (!projectId) {
        res.status(400).json({ error: 'Invalid projectId query parameter' });
        return;
      }
      if (!assertProjectAccess(projectId, userId, 'read', res)) return;
      const assessments = db
        .prepare(
          `SELECT ra.*, p.name AS project_name
           FROM release_assessments ra JOIN projects p ON p.id = ra.project_id
           WHERE ra.project_id = ? ORDER BY ra.id DESC LIMIT 30`
        )
        .all(projectId);
      res.json({ assessments });
      return;
    }

    const assessments = db
      .prepare(
        `SELECT ra.*, p.name AS project_name
         FROM release_assessments ra JOIN projects p ON p.id = ra.project_id
         WHERE ${accessClause} ORDER BY ra.id DESC LIMIT 50`
      )
      .all(userId, userId, userId);
    res.json({ assessments });
  });

  router.post('/projects/:id/release-risk/assess', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const projectId = Number(req.params.id);
      const userId = req.user!.id;
      if (!assertProjectAccess(projectId, userId, 'write', res)) return;

      const { releaseRef } = (req.body || {}) as { releaseRef?: string };
      const proj = db.prepare('SELECT default_branch FROM projects WHERE id = ?').get(projectId) as
        | { default_branch: string }
        | undefined;
      if (!proj) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const report = await assessReleaseRisk(projectId, releaseRef?.trim() || proj.default_branch || 'HEAD');
      const inserted = db
        .prepare(
          `INSERT INTO release_assessments
            (project_id, release_ref, risk_score, risk_level, factors_json, recommendation, verification_required, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          projectId,
          report.releaseRef,
          report.riskScore,
          report.riskLevel,
          JSON.stringify(report.factors),
          report.recommendation,
          report.verificationRequired ? 1 : 0,
          userId
        );

      recordAuditLog(userId, 'release_risk.assess', 'project', projectId, {
        riskScore: report.riskScore,
        riskLevel: report.riskLevel,
      }, req.ip);

      const assessment = db
        .prepare(
          `SELECT ra.*, p.name AS project_name
           FROM release_assessments ra JOIN projects p ON p.id = ra.project_id
           WHERE ra.id = ?`
        )
        .get(Number(inserted.lastInsertRowid));
      res.status(201).json({ assessment });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Release risk assessment failed' });
    }
  });

  // ==========================================================================
  // Agent 12: Production Reliability & Incident Investigation
  // ==========================================================================
  router.get('/incidents', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const incidents = db
      .prepare(
        `SELECT i.*, p.name AS project_name, m.name AS endpoint_name, m.url AS endpoint_url
         FROM incidents i
         LEFT JOIN projects p ON p.id = i.project_id
         LEFT JOIN monitoring_endpoints m ON m.id = i.endpoint_id
         WHERE i.user_id = ? OR (i.project_id IS NOT NULL AND ${accessClause})
         ORDER BY i.id DESC LIMIT 100`
      )
      .all(userId, userId, userId, userId);
    res.json({ incidents });
  });

  router.post('/incidents/investigate', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const { projectId = null, endpointId = null, title, logExcerpt } = (req.body || {}) as {
      projectId?: number | string | null;
      endpointId?: number | string | null;
      title?: string;
      logExcerpt?: string;
    };

    let validProjectId: number | null = null;
    if (projectId !== null && projectId !== undefined && projectId !== '') {
      validProjectId = parsePositiveIntId(projectId);
      if (!validProjectId) {
        res.status(400).json({ error: 'Invalid projectId' });
        return;
      }
    }
    let validEndpointId: number | null = null;
    if (endpointId !== null && endpointId !== undefined && endpointId !== '') {
      validEndpointId = parsePositiveIntId(endpointId);
      if (!validEndpointId) {
        res.status(400).json({ error: 'Invalid endpointId' });
        return;
      }
    }

    if (validProjectId && !assertProjectAccess(validProjectId, userId, 'write', res)) return;
    if (validEndpointId) {
      const ep = db
        .prepare('SELECT id FROM monitoring_endpoints WHERE id = ? AND user_id = ?')
        .get(validEndpointId, userId);
      if (!ep) {
        res.status(404).json({ error: 'Monitoring endpoint not found' });
        return;
      }
    }

    const investigation = investigateReliabilityIncident({
      userId,
      projectId: validProjectId,
      endpointId: validEndpointId,
      title,
      logExcerpt,
    });

    const inserted = db
      .prepare(
        `INSERT INTO incidents
          (project_id, endpoint_id, user_id, title, severity, status, root_cause, correlated_signals_json, recovery_steps_json, log_excerpt)
         VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`
      )
      .run(
        validProjectId,
        validEndpointId,
        userId,
        investigation.title,
        investigation.severity,
        investigation.rootCause,
        JSON.stringify(investigation.correlatedSignals),
        JSON.stringify(investigation.recoverySteps),
        (logExcerpt || '').slice(0, 4000)
      );

    const incidentId = Number(inserted.lastInsertRowid);
    recordAuditLog(userId, 'incident.investigate', 'incident', incidentId, {
      severity: investigation.severity,
      projectId: validProjectId,
      endpointId: validEndpointId,
    }, req.ip);

    const incident = db
      .prepare(
        `SELECT i.*, p.name AS project_name, m.name AS endpoint_name, m.url AS endpoint_url
         FROM incidents i
         LEFT JOIN projects p ON p.id = i.project_id
         LEFT JOIN monitoring_endpoints m ON m.id = i.endpoint_id
         WHERE i.id = ?`
      )
      .get(incidentId);
    res.status(201).json({ incident });
  });

  router.patch('/incidents/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const incidentId = parsePositiveIntId(req.params.id);
    if (!incidentId) {
      res.status(400).json({ error: 'Invalid incident ID' });
      return;
    }
    const userId = req.user!.id;
    const { status } = (req.body || {}) as { status?: string };
    if (!status || !['open', 'investigating', 'mitigated', 'resolved'].includes(status)) {
      res.status(400).json({ error: 'status must be open, investigating, mitigated, or resolved' });
      return;
    }

    const row = db
      .prepare('SELECT id, user_id, project_id FROM incidents WHERE id = ?')
      .get(incidentId) as { id: number; user_id: number; project_id: number | null } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Incident not found' });
      return;
    }

    if (row.project_id) {
      if (!assertProjectAccess(row.project_id, userId, 'write', res)) return;
    } else if (row.user_id !== userId) {
      res.status(404).json({ error: 'Incident not found' });
      return;
    }

    db.prepare(
      `UPDATE incidents
       SET status = ?,
           resolved_at = CASE WHEN ? = 'resolved' THEN datetime('now') ELSE NULL END,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(status, status, incidentId);

    recordAuditLog(userId, 'incident.update_status', 'incident', incidentId, { status }, req.ip);
    const updated = db
      .prepare(
        `SELECT i.*, p.name AS project_name, m.name AS endpoint_name, m.url AS endpoint_url
         FROM incidents i
         LEFT JOIN projects p ON p.id = i.project_id
         LEFT JOIN monitoring_endpoints m ON m.id = i.endpoint_id
         WHERE i.id = ?`
      )
      .get(incidentId);
    res.json({ incident: updated });
  });

  // ==========================================================================
  // Agent 13: Engineering Documentation Center
  // ==========================================================================
  router.get('/docs', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const rawProjectId = req.query.projectId;
    if (rawProjectId !== undefined && rawProjectId !== '') {
      const projectId = parsePositiveIntId(rawProjectId);
      if (!projectId) {
        res.status(400).json({ error: 'Invalid projectId query parameter' });
        return;
      }
      if (!assertProjectAccess(projectId, userId, 'read', res)) return;
      const docs = db
        .prepare(
          `SELECT da.*, p.name AS project_name
           FROM documentation_artifacts da JOIN projects p ON p.id = da.project_id
           WHERE da.project_id = ? ORDER BY da.updated_at DESC`
        )
        .all(projectId);
      res.json({ docs });
      return;
    }

    const docs = db
      .prepare(
        `SELECT da.*, p.name AS project_name
         FROM documentation_artifacts da JOIN projects p ON p.id = da.project_id
         WHERE ${accessClause} ORDER BY da.updated_at DESC LIMIT 100`
      )
      .all(userId, userId, userId);
    res.json({ docs });
  });

  router.post('/projects/:id/docs/generate', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const projectId = Number(req.params.id);
      const userId = req.user!.id;
      if (!assertProjectAccess(projectId, userId, 'write', res)) return;

      const { docType = 'overview' } = (req.body || {}) as { docType?: DocArtifactType };
      if (!VALID_DOC_TYPES.includes(docType)) {
        res.status(400).json({ error: `docType must be one of: ${VALID_DOC_TYPES.join(', ')}` });
        return;
      }

      const llmConfig = getUserLLMConfig(userId);
      const generated = await generateDocumentationArtifact(projectId, docType, llmConfig);

      db.prepare(
        `INSERT INTO documentation_artifacts (project_id, doc_type, title, content_markdown, provider_used, updated_at)
         VALUES (?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(project_id, doc_type) DO UPDATE SET
           title = excluded.title,
           content_markdown = excluded.content_markdown,
           provider_used = excluded.provider_used,
           updated_at = datetime('now')`
      ).run(projectId, docType, generated.title, generated.markdown, generated.providerUsed);

      recordAuditLog(userId, 'docs.generate', 'project', projectId, { docType }, req.ip);

      const doc = db
        .prepare(
          `SELECT da.*, p.name AS project_name
           FROM documentation_artifacts da JOIN projects p ON p.id = da.project_id
           WHERE da.project_id = ? AND da.doc_type = ?`
        )
        .get(projectId, docType);
      res.status(201).json({ doc });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Documentation generation failed' });
    }
  });

  // ==========================================================================
  // Agent 14: Team Collaboration, Organizations, Memberships & RBAC
  // ==========================================================================
  router.get('/team/overview', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const organizations = db
      .prepare(
        `SELECT o.*, tm.role AS my_role,
          (SELECT COUNT(*) FROM team_memberships m2 WHERE m2.organization_id = o.id) AS member_count
         FROM organizations o
         JOIN team_memberships tm ON tm.organization_id = o.id
         WHERE tm.user_id = ?
         ORDER BY o.id DESC`
      )
      .all(userId);

    const memberships = db
      .prepare(
        `SELECT tm.*, u.email AS user_email, u.name AS user_name, o.name AS organization_name
         FROM team_memberships tm
         JOIN users u ON u.id = tm.user_id
         JOIN organizations o ON o.id = tm.organization_id
         WHERE tm.organization_id IN (SELECT organization_id FROM team_memberships WHERE user_id = ?)
         ORDER BY tm.organization_id ASC, tm.id ASC`
      )
      .all(userId);

    const repositoryPermissions = db
      .prepare(
        `SELECT rp.*, u.email AS user_email, u.name AS user_name, p.name AS project_name
         FROM repository_permissions rp
         JOIN users u ON u.id = rp.user_id
         JOIN projects p ON p.id = rp.project_id
         WHERE ${accessClause}
         ORDER BY rp.id DESC`
      )
      .all(userId, userId, userId);

    const recentActivity = db
      .prepare(
        `SELECT a.*, u.name AS actor_name, u.email AS actor_email
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
         WHERE a.user_id = ?
         ORDER BY a.id DESC LIMIT 40`
      )
      .all(userId);

    res.json({ organizations, memberships, repositoryPermissions, recentActivity });
  });

  router.post('/team/organizations', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const { name } = (req.body || {}) as { name?: string };
    if (!name || !name.trim()) {
      res.status(400).json({ error: 'Organization name is required' });
      return;
    }

    const baseSlug = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'org';
    const slug = `${baseSlug}-${Date.now().toString(36).slice(-4)}`;

    const inserted = db
      .prepare('INSERT INTO organizations (name, slug, owner_id) VALUES (?, ?, ?)')
      .run(name.trim(), slug, userId);
    const orgId = Number(inserted.lastInsertRowid);

    db.prepare('INSERT INTO team_memberships (organization_id, user_id, role) VALUES (?, ?, ?)').run(
      orgId,
      userId,
      'owner'
    );

    recordAuditLog(userId, 'team.create_organization', 'organization', orgId, { name: name.trim(), slug }, req.ip);
    const organization = db
      .prepare(
        `SELECT o.*, 'owner' AS my_role, 1 AS member_count FROM organizations o WHERE o.id = ?`
      )
      .get(orgId);
    res.status(201).json({ organization });
  });

  router.post('/team/organizations/:id/members', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const orgId = parsePositiveIntId(req.params.id);
    if (!orgId) {
      res.status(400).json({ error: 'Invalid organization ID' });
      return;
    }
    const actorId = req.user!.id;
    const { email, role = 'engineer' } = (req.body || {}) as { email?: string; role?: string };

    if (!['viewer', 'engineer', 'maintainer', 'admin'].includes(role)) {
      res.status(400).json({ error: 'role must be viewer, engineer, maintainer, or admin' });
      return;
    }

    const actorMember = db
      .prepare('SELECT role FROM team_memberships WHERE organization_id = ? AND user_id = ?')
      .get(orgId, actorId) as { role: string } | undefined;
    if (!actorMember) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }
    if (actorMember.role !== 'owner' && actorMember.role !== 'admin') {
      res.status(403).json({ error: 'Only organization owners or admins can invite members' });
      return;
    }

    const normEmail = (email || '').trim().toLowerCase();
    const targetUser = db
      .prepare('SELECT id, email, name FROM users WHERE email = ?')
      .get(normEmail) as { id: number; email: string; name: string } | undefined;
    if (!targetUser) {
      res.status(404).json({ error: 'No registered DeployMind user found with that email address' });
      return;
    }

    db.prepare(
      `INSERT INTO team_memberships (organization_id, user_id, role)
       VALUES (?, ?, ?)
       ON CONFLICT(organization_id, user_id) DO UPDATE SET role = excluded.role`
    ).run(orgId, targetUser.id, role);

    db.prepare(
      `INSERT INTO notifications (user_id, title, message, severity, link)
       VALUES (?, ?, ?, 'info', '/team')`
    ).run(targetUser.id, 'Added to engineering organization', `You were assigned the "${role}" role.`, );

    recordAuditLog(actorId, 'team.upsert_member', 'organization', orgId, {
      targetUserId: targetUser.id,
      email: targetUser.email,
      role,
    }, req.ip);

    res.status(201).json({
      member: { organization_id: orgId, user_id: targetUser.id, role, user_email: targetUser.email, user_name: targetUser.name },
    });
  });

  router.delete('/team/organizations/:id/members/:memberUserId', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const orgId = parsePositiveIntId(req.params.id);
    const targetUserId = parsePositiveIntId(req.params.memberUserId);
    if (!orgId || !targetUserId) {
      res.status(400).json({ error: 'Invalid organization or member user ID' });
      return;
    }
    const actorId = req.user!.id;

    const actorMember = db
      .prepare('SELECT role FROM team_memberships WHERE organization_id = ? AND user_id = ?')
      .get(orgId, actorId) as { role: string } | undefined;
    if (!actorMember) {
      res.status(404).json({ error: 'Organization not found' });
      return;
    }
    if (actorMember.role !== 'owner' && actorMember.role !== 'admin') {
      res.status(403).json({ error: 'Only organization owners or admins can remove members' });
      return;
    }

    const org = db.prepare('SELECT owner_id FROM organizations WHERE id = ?').get(orgId) as
      | { owner_id: number }
      | undefined;
    if (org && org.owner_id === targetUserId) {
      res.status(400).json({ error: 'Cannot remove the organization owner' });
      return;
    }

    db.prepare('DELETE FROM team_memberships WHERE organization_id = ? AND user_id = ?').run(orgId, targetUserId);
    recordAuditLog(actorId, 'team.remove_member', 'organization', orgId, { targetUserId }, req.ip);
    res.json({ ok: true });
  });

  router.post('/team/projects/:projectId/organization', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.projectId);
    const userId = req.user!.id;
    if (!assertProjectAccess(projectId, userId, 'admin', res)) return;

    const { organizationId } = (req.body || {}) as { organizationId?: number | null };
    if (organizationId !== null && organizationId !== undefined) {
      const membership = db
        .prepare('SELECT role FROM team_memberships WHERE organization_id = ? AND user_id = ?')
        .get(Number(organizationId), userId);
      if (!membership) {
        res.status(403).json({ error: 'You must belong to the target organization' });
        return;
      }
      db.prepare(`UPDATE projects SET organization_id = ?, updated_at = datetime('now') WHERE id = ?`).run(
        Number(organizationId),
        projectId
      );
    } else {
      db.prepare(`UPDATE projects SET organization_id = NULL, updated_at = datetime('now') WHERE id = ?`).run(projectId);
    }

    recordAuditLog(userId, 'team.assign_project_org', 'project', projectId, { organizationId }, req.ip);
    res.json({ ok: true });
  });

  router.get('/team/projects/:projectId/permissions', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.projectId);
    if (!assertProjectAccess(projectId, req.user!.id, 'read', res)) return;
    const permissions = db
      .prepare(
        `SELECT rp.*, u.email AS user_email, u.name AS user_name
         FROM repository_permissions rp
         JOIN users u ON u.id = rp.user_id
         WHERE rp.project_id = ?
         ORDER BY rp.id DESC`
      )
      .all(projectId);
    res.json({ permissions });
  });

  router.post('/team/projects/:projectId/permissions', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.projectId);
    const actorId = req.user!.id;
    if (!assertProjectAccess(projectId, actorId, 'admin', res)) return;

    const { email, permission = 'write' } = (req.body || {}) as { email?: string; permission?: string };
    if (!['read', 'write', 'approve', 'admin'].includes(permission)) {
      res.status(400).json({ error: 'permission must be read, write, approve, or admin' });
      return;
    }

    const normEmail = (email || '').trim().toLowerCase();
    const targetUser = db
      .prepare('SELECT id, email, name FROM users WHERE email = ?')
      .get(normEmail) as { id: number; email: string; name: string } | undefined;
    if (!targetUser) {
      res.status(404).json({ error: 'No registered user found with that email address' });
      return;
    }

    db.prepare(
      `INSERT INTO repository_permissions (project_id, user_id, permission, granted_by)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id, user_id) DO UPDATE SET
         permission = excluded.permission,
         granted_by = excluded.granted_by`
    ).run(projectId, targetUser.id, permission, actorId);

    db.prepare(
      `INSERT INTO notifications (user_id, title, message, severity, link)
       VALUES (?, ?, ?, 'info', ?)`
    ).run(
      targetUser.id,
      'Repository access updated',
      `Granted "${permission}" access to project #${projectId}.`,
      `/projects/${projectId}`
    );

    recordAuditLog(actorId, 'team.grant_repo_permission', 'project', projectId, {
      targetUserId: targetUser.id,
      permission,
    }, req.ip);

    const permissions = db
      .prepare(
        `SELECT rp.*, u.email AS user_email, u.name AS user_name
         FROM repository_permissions rp
         JOIN users u ON u.id = rp.user_id
         WHERE rp.project_id = ?`
      )
      .all(projectId);
    res.status(201).json({ permissions });
  });

  router.delete('/team/projects/:projectId/permissions/:targetUserId', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.projectId);
    const targetUserId = Number(req.params.targetUserId);
    if (!assertProjectAccess(projectId, req.user!.id, 'admin', res)) return;

    db.prepare('DELETE FROM repository_permissions WHERE project_id = ? AND user_id = ?').run(projectId, targetUserId);
    recordAuditLog(req.user!.id, 'team.revoke_repo_permission', 'project', projectId, { targetUserId }, req.ip);
    res.json({ ok: true });
  });
}

function safeJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
