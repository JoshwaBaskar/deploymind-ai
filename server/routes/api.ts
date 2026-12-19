import AdmZip from 'adm-zip';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import {
  approveAndVerifyRepair,
  generateRepairProposalForIssue,
  runProjectAnalysisPipeline,
} from '../agents/orchestrator.ts';
import { checkLLMHealth, getDefaultLLMConfig, type LLMConfig } from '../ai/llmProvider.ts';
import { db, workspaceRoot } from '../db/database.ts';
import {
  ArchiveLimitError,
  GitHubApiError,
  createInstallationAccessToken,
  createGitHubRepairPullRequest,
  downloadGitHubArchiveToWorkspace,
  exchangeOAuthCodeForUserToken,
  fetchGitHubUserIdentity,
  fetchWorkflowRunJobDetails,
  getGitHubAppConfig,
  getGitHubConfigStatus,
  getInstallationMetadata,
  listInstallationRepositories,
  listRepoBranchesCommitsWorkflows,
  listUserAppInstallations,
  listUserOAuthRepositories,
  revokeGitHubOAuthGrant,
  validateBranchName,
  verifyGitHubWebhookSignature,
} from '../github/githubClient.ts';
import {
  GITHUB_STATE_COOKIE_NAME,
  consumeGitHubOAuthState,
  createGitHubOAuthState,
  getGitHubCallbackUri,
  getOAuthStateCookieOptions,
  isSecureRequest,
  parseCookies,
  renderGitHubCallbackHtml,
} from '../oauthHelpers.ts';
import { probeEndpoint } from '../monitoring/healthProber.ts';
import { provisionSampleProjectsForUser } from '../sample/seedSamples.ts';
import {
  accessibleProjectsClause,
  assertProjectAccess,
  type AuthenticatedRequest,
  createCsrfToken,
  createSessionForUser,
  hashPassword,
  recordAuditLog,
  requireAuth,
  requireRole,
  verifyPassword,
} from '../security/auth.ts';
import {
  decryptSecret,
  encryptSecret,
  isPersistentEncryptionConfigured,
  redactSecrets,
  resolveSafePath,
  validateSafeMonitorUrl,
} from '../security/guardrails.ts';
import { registerPlatformRoutes } from './platformRoutes.ts';


const SESSION_COOKIE_NAME = 'deploymind_session';

function getSessionCookieOptions(req: Request) {
  const secure = isSecureRequest(req);
  return {
    httpOnly: true,
    secure,
    sameSite: secure ? ('none' as const) : ('lax' as const),
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}


const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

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

const authRateBuckets = new Map<string, number[]>();
const MAX_RATE_BUCKETS = 5000;

function isAuthRateLimited(key: string, maxRequests: number, windowMs = 60_000): boolean {
  const now = Date.now();
  if (authRateBuckets.size > MAX_RATE_BUCKETS) {
    for (const [k, timestamps] of authRateBuckets.entries()) {
      const fresh = timestamps.filter((ts) => now - ts < windowMs);
      if (fresh.length === 0) {
        authRateBuckets.delete(k);
      } else {
        authRateBuckets.set(k, fresh);
      }
    }
  }
  const prev = (authRateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
  if (prev.length >= maxRequests) {
    authRateBuckets.set(key, prev);
    return true;
  }
  prev.push(now);
  authRateBuckets.set(key, prev);
  return false;
}

function validateOllamaUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Ollama Base URL must use http:// or https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Credentials in Ollama Base URL are not permitted');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'metadata.google.internal' ||
    host === '169.254.169.254' ||
    host.startsWith('169.254.') ||
    host.includes('169.254.169.254')
  ) {
    throw new Error('Cloud metadata and link-local addresses are blocked');
  }
  return parsed.origin;
}

export function createApiRouter(): express.Router {
  const router = express.Router();
  const accessClause = accessibleProjectsClause('p');

  // ============================================================================
  // Health & Bootstrap Status
  // ============================================================================
  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'deploymind-ai', timestamp: new Date().toISOString() });
  });

  // ============================================================================
  // Authentication Endpoints
  // ============================================================================
  router.get('/auth/bootstrap-status', (_req: Request, res: Response) => {
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    const passcodeConfigured = Boolean(process.env.DEPLOYMIND_ADMIN_PASSCODE?.trim());
    res.json({
      hasUsers: countRow.cnt > 0,
      passcodeConfigured,
    });
  });

 router.post('/auth/register', async (req: Request, res: Response) => {
  try {
    const regLimit = Number(process.env.DEPLOYMIND_REG_RATE_LIMIT || 40);

    if (isAuthRateLimited(`reg:${req.ip || 'unknown'}`, regLimit)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({
        error: 'Too many registration requests. Please try again shortly.',
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object'
      ? req.body
      : {}) as Record<string, unknown>;

    const email = typeof body.email === 'string'
      ? body.email.trim().toLowerCase()
      : '';

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    const provisionSamples =
      typeof body.provisionSamples === 'boolean'
        ? body.provisionSamples
        : true;

    const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

    if (!emailValid || !name || password.length < 8 || password.length > 256) {
      res.status(400).json({
        error: 'Valid email address, name, and password (8-256 chars) are required',
      });
      return;
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);

    if (existing) {
      res.status(409).json({
        error: 'An account with this email already exists',
      });
      return;
    }

    const countRow = db.prepare(
      'SELECT COUNT(*) AS cnt FROM users'
    ).get() as { cnt: number };

    const role = countRow.cnt === 0 ? 'admin' : 'engineer';
    const passwordHash = hashPassword(password);

    const inserted = db
      .prepare(
        'INSERT INTO users (email, name, password_hash, role) VALUES (?, ?, ?, ?)'
      )
      .run(email, name, passwordHash, role);

    const userId = Number(inserted.lastInsertRowid);

    const { token, expiresAt } = createSessionForUser(userId);
    const csrfToken = createCsrfToken(token);

    res.cookie(
      SESSION_COOKIE_NAME,
      token,
      getSessionCookieOptions(req)
    );

    recordAuditLog(
      userId,
      'auth.register',
      'user',
      userId,
      { email, role },
      req.ip
    );

    if (provisionSamples) {
      await provisionSampleProjectsForUser(userId);
    }

    const user = db
      .prepare(
        'SELECT id, email, name, role, avatar_url, created_at FROM users WHERE id = ?'
      )
      .get(userId);

    res.status(201).json({ token, csrfToken, expiresAt, user });
  } catch (err) {
    console.error('[DeployMind] Register error:', err instanceof Error ? err.message : err);
    res.status(500).json({
      error: 'Registration failed',
    });
  }
});

  router.post('/auth/login', (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const normEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!normEmail || !password || password.length > 256) {
      res.status(400).json({ error: 'Valid email and password are required' });
      return;
    }

    const loginLimit = Number(process.env.DEPLOYMIND_LOGIN_RATE_LIMIT || 15);
    if (isAuthRateLimited(`login:${req.ip || 'unknown'}:${normEmail}`, loginLimit)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Too many login attempts for this account. Please wait 60 seconds.' });
      return;
    }

    const userRow = db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(normEmail) as
      | {
          id: number;
          email: string;
          name: string;
          password_hash: string;
          role: string;
          avatar_url: string | null;
          created_at: string;
        }
      | undefined;

    if (!userRow || !verifyPassword(password, userRow.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const { token, expiresAt } = createSessionForUser(userRow.id);
    const csrfToken = createCsrfToken(token);
    res.cookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions(req));
    recordAuditLog(userRow.id, 'auth.login', 'user', userRow.id, { email: normEmail }, req.ip);

    res.json({
      token,
      csrfToken,
      expiresAt,
      user: {
        id: userRow.id,
        email: userRow.email,
        name: userRow.name,
        role: userRow.role,
        avatar_url: userRow.avatar_url,
        created_at: userRow.created_at,
      },
    });
  });

  
  router.post(
    '/auth/logout',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      if (req.sessionTokenHash) {
        db.prepare(
          'DELETE FROM sessions WHERE token_hash = ?'
        ).run(req.sessionTokenHash);
      }

      const secure = isSecureRequest(req);
      res.clearCookie(SESSION_COOKIE_NAME, {
        httpOnly: true,
        secure,
        sameSite: secure ? 'none' : 'lax',
        path: '/',
      });

      res.json({ ok: true });
    }
  );

  router.get(
    '/auth/me',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ user: req.user });
    }
  );

  router.get(
    '/auth/csrf',
    requireAuth,
    (req: AuthenticatedRequest, res: Response) => {
      const sessionToken = req.cookies?.[SESSION_COOKIE_NAME];

      if (!sessionToken) {
        res.status(401).json({
          error: 'Cookie session required',
        });
        return;
      }

      const csrfToken = createCsrfToken(sessionToken);

      res.setHeader('Cache-Control', 'no-store');
      res.json({ csrfToken });
    }
  );


  // ============================================================================
  // Global Search, Notifications, Overview & Settings
  // ============================================================================
  router.get('/overview', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const projects = db
      .prepare(`SELECT * FROM projects p WHERE ${accessClause} ORDER BY p.updated_at DESC`)
      .all(userId, userId, userId) as Array<Record<string, unknown>>;
    const issues = db
      .prepare(
        `SELECT d.*, p.name AS project_name
         FROM detected_issues d
         JOIN projects p ON p.id = d.project_id
         WHERE ${accessClause}
         ORDER BY d.id DESC`
      )
      .all(userId, userId, userId) as Array<Record<string, unknown>>;
    const repairs = db
      .prepare(
        `SELECT r.*, p.name AS project_name
         FROM repair_suggestions r
         JOIN projects p ON p.id = r.project_id
         WHERE ${accessClause}
         ORDER BY r.id DESC`
      )
      .all(userId, userId, userId) as Array<Record<string, unknown>>;
    const deployments = db
      .prepare(
        `SELECT dc.*, p.name AS project_name
         FROM deployment_configurations dc
         JOIN projects p ON p.id = dc.project_id
         WHERE ${accessClause}`
      )
      .all(userId, userId, userId) as Array<Record<string, unknown>>;
    const endpoints = db
      .prepare('SELECT * FROM monitoring_endpoints WHERE user_id = ?')
      .all(userId) as Array<Record<string, unknown>>;
    const recentActivities = db
      .prepare(
        `SELECT e.*, t.project_id, t.task_type, p.name AS project_name
         FROM agent_executions e
         JOIN agent_tasks t ON t.id = e.task_id
         JOIN projects p ON p.id = t.project_id
         WHERE ${accessClause}
         ORDER BY e.id DESC LIMIT 20`
      )
      .all(userId, userId, userId);
    const recentTasks = db
      .prepare(
        `SELECT t.*, p.name AS project_name
         FROM agent_tasks t
         JOIN projects p ON p.id = t.project_id
         WHERE ${accessClause}
         ORDER BY t.id DESC LIMIT 8`
      )
      .all(userId, userId, userId);
    const verifications = db
      .prepare(
        `SELECT v.*
         FROM verification_results v
         JOIN projects p ON p.id = v.project_id
         WHERE ${accessClause}`
      )
      .all(userId, userId, userId) as Array<{ passed: number; duration_ms: number; created_at: string }>;
    const codeReviewsOpenRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM code_reviews cr JOIN projects p ON p.id = cr.project_id WHERE ${accessClause} AND cr.status = 'open'`
      )
      .get(userId, userId, userId) as { cnt: number };
    const generatedTests = db
      .prepare(
        `SELECT gt.status FROM generated_tests gt JOIN projects p ON p.id = gt.project_id WHERE ${accessClause}`
      )
      .all(userId, userId, userId) as Array<{ status: string }>;
    const latestRisk = db
      .prepare(
        `SELECT ra.*, p.name AS project_name
         FROM release_assessments ra
         JOIN projects p ON p.id = ra.project_id
         WHERE ${accessClause}
         ORDER BY ra.id DESC LIMIT 1`
      )
      .get(userId, userId, userId) as Record<string, unknown> | undefined;
    const activeIncidentsRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM incidents i
         LEFT JOIN projects p ON p.id = i.project_id
         WHERE (i.user_id = ? OR (i.project_id IS NOT NULL AND ${accessClause})) AND i.status != 'resolved'`
      )
      .get(userId, userId, userId, userId) as { cnt: number };
    const ghConn = db
      .prepare('SELECT github_username, scopes, connected_at FROM github_connections WHERE user_id = ?')
      .get(userId);
    const ghInstRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM github_installations WHERE user_id = ? AND status = ?')
      .get(userId, 'active') as { cnt: number };
    const ghRepoRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM github_repositories WHERE user_id = ?')
      .get(userId) as { cnt: number };

    const severityCounts = { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 };
    for (const iss of issues) {
      const sev = String(iss.severity) as keyof typeof severityCounts;
      if (sev in severityCounts) severityCounts[sev]++;
    }

    const categoryMap: Record<string, number> = {};
    for (const iss of issues) {
      const cat = String(iss.category || 'general');
      categoryMap[cat] = (categoryMap[cat] || 0) + 1;
    }

    const repairStatusCounts = {
      Pending: repairs.filter((r) => r.status === 'pending').length,
      Verified: repairs.filter((r) => r.status === 'verified' || r.status === 'pr_created').length,
      Rejected: repairs.filter((r) => r.status === 'rejected').length,
    };

    const verificationPerformance = verifications.slice(-10).map((v, idx) => ({
      run: `#${idx + 1}`,
      durationMs: v.duration_ms,
      passed: v.passed === 1 ? 100 : 0,
    }));

    const repairedCount = issues.filter((i) => i.repair_status === 'repaired').length;
    const pendingApprovals = repairStatusCounts.Pending;
    const verifiedRepairs = repairStatusCounts.Verified;
    const criticalSecurityCount = issues.filter(
      (i) => (i.category === 'security' || i.severity === 'Critical') && i.repair_status !== 'repaired'
    ).length;
    const buildSuccessRate =
      verifications.length > 0
        ? Math.round((verifications.filter((v) => v.passed === 1).length / verifications.length) * 100)
        : null;
    const avgReadiness =
      deployments.length > 0
        ? Math.round(deployments.reduce((acc, d) => acc + Number(d.readiness_score || 0), 0) / deployments.length)
        : null;
    const syncedOrImportedRepos = Math.max(
      ghRepoRow.cnt,
      projects.filter((p) => p.source_type === 'github').length
    );

    res.json({
      metrics: {
        connectedRepositories: syncedOrImportedRepos,
        totalProjects: projects.length,
        sampleProjects: projects.filter((p) => p.source_type === 'sample').length,
        projectsAnalyzed: projects.filter((p) => Boolean(p.last_analyzed_at)).length,
        errorsDetected: issues.length,
        issuesRepaired: repairedCount,
        pendingApprovals,
        verifiedRepairs,
        buildSuccessRate,
        deploymentHealthAvg: avgReadiness,
        monitoredEndpoints: endpoints.length,
        githubConnected: Boolean(ghConn || ghInstRow.cnt > 0),
        codeReviewOpen: codeReviewsOpenRow.cnt,
        criticalSecurityCount,
        testsGenerated: generatedTests.filter((t) => t.status === 'generated').length,
        testsPassed: generatedTests.filter((t) => t.status === 'passed').length,
        testsFailed: generatedTests.filter((t) => t.status === 'failed').length,
        activeIncidents: activeIncidentsRow.cnt,
      },
      latestReleaseRisk: latestRisk || null,
      recentPullRequests: repairs.filter((r) => Boolean(r.pr_url)).slice(0, 5),
      recentTasks,
      severityDistribution: Object.entries(severityCounts).map(([name, value]) => ({ name, value })),
      categoryDistribution: Object.entries(categoryMap).map(([name, value]) => ({ name, value })),
      repairOutcomeDistribution: Object.entries(repairStatusCounts).map(([name, value]) => ({ name, value })),
      verificationPerformance,
      deployments,
      recentActivities,
      projects: projects.slice(0, 6),
    });
  });

  router.get('/search', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const q = String(req.query.q || '').trim();
    if (!q) {
      res.json({ projects: [], issues: [], repairs: [] });
      return;
    }
    const like = `%${q}%`;
    const userId = req.user!.id;
    const projects = db
      .prepare(`SELECT id, name, source_type, status FROM projects p WHERE ${accessClause} AND (p.name LIKE ? OR p.description LIKE ?) LIMIT 8`)
      .all(userId, userId, userId, like, like);
    const issues = db
      .prepare(
        `SELECT d.id, d.title, d.severity, d.file_path, d.project_id
         FROM detected_issues d JOIN projects p ON p.id = d.project_id
         WHERE ${accessClause} AND (d.title LIKE ? OR d.error_message LIKE ? OR d.file_path LIKE ?) LIMIT 8`
      )
      .all(userId, userId, userId, like, like, like);
    const repairs = db
      .prepare(
        `SELECT r.id, r.summary, r.status, r.branch_name, r.project_id
         FROM repair_suggestions r JOIN projects p ON p.id = r.project_id
         WHERE ${accessClause} AND (r.summary LIKE ? OR r.branch_name LIKE ?) LIMIT 8`
      )
      .all(userId, userId, userId, like, like);

    res.json({ projects, issues, repairs });
  });

  router.get('/notifications', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const items = db
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30')
      .all(req.user!.id);
    res.json({ notifications: items });
  });

  router.post('/notifications/:id/read', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const notificationId = parsePositiveIntId(req.params.id);
    if (!notificationId) {
      res.status(400).json({ error: 'Invalid notification ID' });
      return;
    }
    const result = db.prepare('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?').run(
      notificationId,
      req.user!.id
    );
    if (result.changes === 0) {
      res.status(404).json({ error: 'Notification not found' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/notifications/read-all', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(req.user!.id);
    res.json({ ok: true });
  });

  // ============================================================================
  // Projects & ZIP Upload
  // ============================================================================
  router.get('/projects', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const rows = db
      .prepare(
        `SELECT p.*,
          (SELECT COUNT(*) FROM detected_issues d WHERE d.project_id = p.id) AS issue_count,
          (SELECT COUNT(*) FROM detected_issues d WHERE d.project_id = p.id AND d.repair_status = 'repaired') AS repaired_count,
          (SELECT readiness_score FROM deployment_configurations dc WHERE dc.project_id = p.id) AS deployment_readiness,
          (SELECT provider FROM deployment_configurations dc WHERE dc.project_id = p.id) AS deployment_provider
         FROM projects p WHERE ${accessClause} ORDER BY p.id DESC`
      )
      .all(userId, userId, userId);
    res.json({ projects: rows });
  });

  router.post('/projects', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { name, description = '', files } = req.body as {
        name?: string;
        description?: string;
        files?: Array<{ path: string; content: string }>;
      };
      if (!name?.trim()) {
        res.status(400).json({ error: 'Project name is required' });
        return;
      }
      const userId = req.user!.id;
      const projDir = path.join(workspaceRoot, `user_${userId}`, `proj_${Date.now()}`);
      fs.mkdirSync(projDir, { recursive: true });

      if (Array.isArray(files)) {
        for (const f of files) {
          if (!f.path || typeof f.content !== 'string') continue;
          const safeDest = resolveSafePath(projDir, f.path);
          fs.mkdirSync(path.dirname(safeDest), { recursive: true });
          fs.writeFileSync(safeDest, f.content, 'utf8');
        }
      }

      const inserted = db
        .prepare(
          `INSERT INTO projects (user_id, name, description, source_type, workspace_path, status)
           VALUES (?, ?, ?, 'local', ?, 'ready')`
        )
        .run(userId, name.trim(), description.trim(), projDir);
      const projectId = Number(inserted.lastInsertRowid);
      recordAuditLog(userId, 'project.create', 'project', projectId, { name }, req.ip);

      const taskId = Array.isArray(files) && files.length > 0 ? await runProjectAnalysisPipeline(projectId, userId) : null;
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
      res.status(201).json({ project, taskId });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create project' });
    }
  });

  router.post(
    '/projects/upload-zip',
    requireAuth,
    upload.single('archive'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!req.file) {
          res.status(400).json({ error: 'ZIP archive file is required under field "archive"' });
          return;
        }
        const projectName =
          String(req.body.name || '').trim() ||
          req.file.originalname.replace(/\.zip$/i, '') ||
          `uploaded-project-${Date.now()}`;
        const description = String(req.body.description || 'Uploaded via ZIP archive').trim();
        const userId = req.user!.id;

        const projDir = path.join(workspaceRoot, `user_${userId}`, `zip_${Date.now()}`);
        fs.mkdirSync(projDir, { recursive: true });

        let extracted = 0;
        try {
          const zip = new AdmZip(req.file.buffer);
          const entries = zip.getEntries();
          let totalUncompressedBytes = 0;
          const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
          const MAX_ENTRY_BYTES = 5 * 1024 * 1024;

          // Detect single top-level wrapper directory inside zip (common in GitHub zip exports)
          const nonDirNames = entries.filter((e) => !e.isDirectory).map((e) => e.entryName);
          const firstSegments = new Set(nonDirNames.map((n) => n.split('/')[0]));
          const stripTopDir = firstSegments.size === 1 && nonDirNames.every((n) => n.includes('/'));

          for (const entry of entries) {
            if (entry.isDirectory) continue;
            if (entry.header.size > MAX_ENTRY_BYTES) continue;
            let rel = entry.entryName.replace(/\\/g, '/');
            if (stripTopDir) {
              rel = rel.split('/').slice(1).join('/');
            }
            if (!rel || rel.includes('\0') || rel.startsWith('__MACOSX/')) continue;
            const dest = resolveSafePath(projDir, rel);
            const dataBuf = entry.getData();
            if (dataBuf.length > MAX_ENTRY_BYTES) continue;
            totalUncompressedBytes += dataBuf.length;
            if (totalUncompressedBytes > MAX_TOTAL_BYTES) {
              throw new Error('ZIP archive uncompressed size exceeds 50 MB workspace limit');
            }
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, dataBuf);
            extracted++;
            if (extracted >= 1500) break;
          }

          if (extracted === 0) {
            fs.rmSync(projDir, { recursive: true, force: true });
            res.status(400).json({ error: 'ZIP archive contained no extractable files' });
            return;
          }
        } catch (extractErr) {
          fs.rmSync(projDir, { recursive: true, force: true });
          res.status(400).json({
            error: extractErr instanceof Error ? extractErr.message : 'Invalid or unsafe ZIP archive',
          });
          return;
        }

        const inserted = db
          .prepare(
            `INSERT INTO projects (user_id, name, description, source_type, workspace_path, status)
             VALUES (?, ?, ?, 'zip', ?, 'ready')`
          )
          .run(userId, projectName, description, projDir);
        const projectId = Number(inserted.lastInsertRowid);

        recordAuditLog(userId, 'project.upload_zip', 'project', projectId, { extracted, projectName }, req.ip);
        const taskId = await runProjectAnalysisPipeline(projectId, userId);
        const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);

        res.status(201).json({ project, extractedFiles: extracted, taskId });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'ZIP upload failed' });
      }
    }
  );

  router.post('/projects/seed-samples', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await provisionSampleProjectsForUser(req.user!.id);
      const projects = db.prepare('SELECT * FROM projects WHERE user_id = ? ORDER BY id DESC').all(req.user!.id);
      res.json({ projects });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to provision samples' });
    }
  });

  router.get('/projects/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.id);
    const accessLevel = assertProjectAccess(projectId, req.user!.id, 'read', res);
    if (!accessLevel) return;

    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const issues = db
      .prepare('SELECT * FROM detected_issues WHERE project_id = ? ORDER BY id DESC')
      .all(projectId);
    const repairs = db
      .prepare('SELECT * FROM repair_suggestions WHERE project_id = ? ORDER BY id DESC')
      .all(projectId);
    const deployment = db
      .prepare('SELECT * FROM deployment_configurations WHERE project_id = ?')
      .get(projectId);
    const tasks = db
      .prepare('SELECT * FROM agent_tasks WHERE project_id = ? ORDER BY id DESC LIMIT 15')
      .all(projectId);
    const executions = db
      .prepare(
        `SELECT e.*, t.task_type
         FROM agent_executions e
         JOIN agent_tasks t ON t.id = e.task_id
         WHERE t.project_id = ?
         ORDER BY e.id DESC LIMIT 40`
      )
      .all(projectId);
    const endpoints = db
      .prepare('SELECT * FROM monitoring_endpoints WHERE user_id = ? AND (project_id = ? OR project_id IS NULL) ORDER BY id DESC')
      .all(req.user!.id, projectId);
    const verifications = db
      .prepare('SELECT * FROM verification_results WHERE project_id = ? ORDER BY id DESC LIMIT 20')
      .all(projectId);
    const repoConfig = db
      .prepare('SELECT * FROM repository_configurations WHERE project_id = ?')
      .get(projectId);

    res.json({ project, accessLevel, issues, repairs, deployment, tasks, executions, endpoints, verifications, repoConfig });
  });

  router.get('/projects/:id/files', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.id);
    if (!assertProjectAccess(projectId, req.user!.id, 'read', res)) return;
    const project = db
      .prepare('SELECT id, workspace_path FROM projects WHERE id = ?')
      .get(projectId) as { id: number; workspace_path: string } | undefined;
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    if (!project.workspace_path || !fs.existsSync(project.workspace_path)) {
      res.json({ files: [], content: null, activePath: null });
      return;
    }

    const walkFiles = (dir: string, relBase = ''): string[] => {
      const results: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '__pycache__') continue;
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          results.push(...walkFiles(full, rel));
        } else if (entry.isFile()) {
          results.push(rel);
        }
        if (results.length >= 250) break;
      }
      return results;
    };

    const files = walkFiles(project.workspace_path).sort();
    const requestedPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';

    if (!requestedPath) {
      res.json({ files, content: null, activePath: null });
      return;
    }

    try {
      const safeTarget = resolveSafePath(project.workspace_path, requestedPath);
      if (!fs.existsSync(safeTarget) || !fs.statSync(safeTarget).isFile()) {
        res.status(404).json({ error: 'File not found in workspace' });
        return;
      }
      const stat = fs.statSync(safeTarget);
      if (stat.size > 160 * 1024) {
        res.json({
          files,
          activePath: requestedPath,
          content: `// File exceeds 160 KB preview limit (${Math.round(stat.size / 1024)} KB).`,
        });
        return;
      }
      const raw = fs.readFileSync(safeTarget, 'utf8');
      res.json({
        files,
        activePath: requestedPath,
        content: redactSecrets(raw),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid file path' });
    }
  });

  router.delete('/projects/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.id);
    if (!assertProjectAccess(projectId, req.user!.id, 'admin', res)) return;
    const project = db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(projectId) as { workspace_path: string; name: string } | undefined;
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    const resolvedRoot = path.resolve(workspaceRoot);
    const resolvedWorkspace = project.workspace_path ? path.resolve(project.workspace_path) : '';
    if (resolvedWorkspace && resolvedWorkspace.startsWith(resolvedRoot + path.sep)) {
      fs.rmSync(resolvedWorkspace, { recursive: true, force: true });
    }
    recordAuditLog(req.user!.id, 'project.delete', 'project', projectId, { name: project.name }, req.ip);
    res.json({ ok: true });
  });

  // ============================================================================
  // Analysis & Issues
  // ============================================================================
  router.post('/projects/:id/analyze', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const projectId = Number(req.params.id);
      if (!assertProjectAccess(projectId, req.user!.id, 'write', res)) return;
      const taskId = await runProjectAnalysisPipeline(projectId, req.user!.id);
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
      const issues = db.prepare('SELECT * FROM detected_issues WHERE project_id = ? ORDER BY id DESC').all(projectId);
      res.json({ taskId, project, issues });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Analysis failed' });
    }
  });

  router.get('/projects/:id/issues', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.id);
    if (!assertProjectAccess(projectId, req.user!.id, 'read', res)) return;
    const issues = db.prepare('SELECT * FROM detected_issues WHERE project_id = ? ORDER BY id DESC').all(projectId);
    res.json({ issues });
  });

  router.get('/issues', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const issues = db
      .prepare(
        `SELECT d.*, p.name AS project_name
         FROM detected_issues d
         JOIN projects p ON p.id = d.project_id
         WHERE ${accessClause}
         ORDER BY d.id DESC`
      )
      .all(userId, userId, userId);
    res.json({ issues });
  });

  router.get('/analysis/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const taskId = parsePositiveIntId(req.params.id);
    if (!taskId) {
      res.status(400).json({ error: 'Invalid task ID' });
      return;
    }
    const userId = req.user!.id;
    const task = db
      .prepare(
        `SELECT t.* FROM agent_tasks t JOIN projects p ON p.id = t.project_id
         WHERE t.id = ? AND ${accessClause}`
      )
      .get(taskId, userId, userId, userId);
    if (!task) {
      res.status(404).json({ error: 'Analysis task not found' });
      return;
    }
    const executions = db
      .prepare('SELECT * FROM agent_executions WHERE task_id = ? ORDER BY id ASC')
      .all(taskId);
    res.json({ task, executions });
  });

  // ============================================================================
  // Code Repairs & Verification
  // ============================================================================
  router.get('/repairs', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const repairs = db
      .prepare(
        `SELECT r.*, p.name AS project_name, d.title AS issue_title, d.severity AS issue_severity
         FROM repair_suggestions r
         JOIN projects p ON p.id = r.project_id
         JOIN detected_issues d ON d.id = r.issue_id
         WHERE ${accessClause}
         ORDER BY r.id DESC`
      )
      .all(userId, userId, userId);
    res.json({ repairs });
  });

  router.post('/issues/:id/repair', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const issueId = parsePositiveIntId(req.params.id);
      if (!issueId) {
        res.status(400).json({ error: 'Invalid issue ID' });
        return;
      }
      const issueRow = db.prepare('SELECT project_id FROM detected_issues WHERE id = ?').get(issueId) as
        | { project_id: number }
        | undefined;
      if (!issueRow) {
        res.status(404).json({ error: 'Issue not found' });
        return;
      }
      if (!assertProjectAccess(issueRow.project_id, req.user!.id, 'write', res)) return;
      const repairId = await generateRepairProposalForIssue(issueId, req.user!.id);
      const repair = db.prepare('SELECT * FROM repair_suggestions WHERE id = ?').get(repairId);
      const files = db.prepare('SELECT * FROM repair_files WHERE repair_id = ?').all(repairId);
      res.status(201).json({ repair, files });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to generate repair' });
    }
  });

  router.get('/repairs/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const repairId = parsePositiveIntId(req.params.id);
    if (!repairId) {
      res.status(400).json({ error: 'Invalid repair ID' });
      return;
    }
    const userId = req.user!.id;
    const repair = db
      .prepare(
        `SELECT r.*, p.name AS project_name, p.source_type, d.title AS issue_title, d.severity, d.error_message
         FROM repair_suggestions r
         JOIN projects p ON p.id = r.project_id
         JOIN detected_issues d ON d.id = r.issue_id
         WHERE r.id = ? AND ${accessClause}`
      )
      .get(repairId, userId, userId, userId);
    if (!repair) {
      res.status(404).json({ error: 'Repair suggestion not found' });
      return;
    }
    const files = db.prepare('SELECT * FROM repair_files WHERE repair_id = ?').all(repairId);
    const verifications = db
      .prepare('SELECT * FROM verification_results WHERE repair_id = ? ORDER BY id DESC')
      .all(repairId);
    res.json({ repair, files, verifications });
  });

  router.post('/repairs/:id/approve', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const repairId = parsePositiveIntId(req.params.id);
      if (!repairId) {
        res.status(400).json({ error: 'Invalid repair ID' });
        return;
      }
      const repairRow = db.prepare('SELECT project_id FROM repair_suggestions WHERE id = ?').get(repairId) as
        | { project_id: number }
        | undefined;
      if (!repairRow) {
        res.status(404).json({ error: 'Repair suggestion not found' });
        return;
      }
      if (!assertProjectAccess(repairRow.project_id, req.user!.id, 'approve', res)) return;
      const outcome = await approveAndVerifyRepair(repairId, req.user!.id);
      res.json(outcome);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to approve repair' });
    }
  });

  router.post('/repairs/:id/reject', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const repairId = parsePositiveIntId(req.params.id);
    if (!repairId) {
      res.status(400).json({ error: 'Invalid repair ID' });
      return;
    }
    const repair = db
      .prepare('SELECT id, issue_id, project_id FROM repair_suggestions WHERE id = ?')
      .get(repairId) as { id: number; issue_id: number; project_id: number } | undefined;
    if (!repair) {
      res.status(404).json({ error: 'Repair suggestion not found' });
      return;
    }
    if (!assertProjectAccess(repair.project_id, req.user!.id, 'approve', res)) return;
    db.prepare(`UPDATE repair_suggestions SET status = 'rejected', updated_at = datetime('now') WHERE id = ?`).run(
      repairId
    );
    db.prepare(`UPDATE detected_issues SET repair_status = 'open', updated_at = datetime('now') WHERE id = ?`).run(
      repair.issue_id
    );
    recordAuditLog(req.user!.id, 'repair.reject', 'repair', repairId, {}, req.ip);
    res.json({ ok: true, status: 'rejected' });
  });

  router.post('/repairs/:id/create-pr', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const repairId = parsePositiveIntId(req.params.id);
      if (!repairId) {
        res.status(400).json({ error: 'Invalid repair ID' });
        return;
      }
      const userId = req.user!.id;
      const repair = db
        .prepare(
          `SELECT r.*, p.name AS project_name, d.root_cause, d.ai_explanation
           FROM repair_suggestions r
           JOIN projects p ON p.id = r.project_id
           JOIN detected_issues d ON d.id = r.issue_id
           WHERE r.id = ?`
        )
        .get(repairId) as
        | {
            id: number;
            project_id: number;
            branch_name: string;
            summary: string;
            explanation: string;
            status: string;
            root_cause: string;
            ai_explanation: string;
          }
        | undefined;

      if (!repair) {
        res.status(404).json({ error: 'Repair not found' });
        return;
      }
      if (!assertProjectAccess(repair.project_id, userId, 'approve', res)) return;
      if (repair.status !== 'verified') {
        res.status(400).json({ error: 'Repair must be approved and verified before opening a Pull Request' });
        return;
      }

      const repoConfig = db
        .prepare('SELECT repo_full_name, default_branch, installation_id FROM repository_configurations WHERE project_id = ?')
        .get(repair.project_id) as
        | { repo_full_name: string; default_branch: string; installation_id: number | null }
        | undefined;

      if (!repoConfig) {
        res.status(400).json({
          error: 'This project is not linked to a GitHub repository.',
        });
        return;
      }

      let accessToken: string | null = null;
      if (repoConfig.installation_id) {
        const inst = db
          .prepare('SELECT id FROM github_installations WHERE user_id = ? AND installation_id = ? AND status = ?')
          .get(userId, repoConfig.installation_id, 'active');
        if (inst) {
          const minted = await createInstallationAccessToken(repoConfig.installation_id);
          accessToken = minted.token;
        }
      }

      if (!accessToken) {
        const ghConn = db
          .prepare('SELECT token_encrypted FROM github_connections WHERE user_id = ?')
          .get(userId) as { token_encrypted: string } | undefined;
        if (ghConn) {
          accessToken = decryptSecret(ghConn.token_encrypted);
        }
      }

      if (!accessToken) {
        res.status(400).json({
          error: 'Active GitHub App installation or user authorization required to open a Pull Request.',
        });
        return;
      }

      const files = db
        .prepare('SELECT file_path, proposed_content FROM repair_files WHERE repair_id = ?')
        .all(repairId) as Array<{ file_path: string; proposed_content: string }>;

      const verifications = db
        .prepare('SELECT command, exit_code, passed FROM verification_results WHERE repair_id = ?')
        .all(repairId) as Array<{ command: string; exit_code: number; passed: number }>;

      const prBody = [
        '## DeployMind AI Autonomous Repair',
        '',
        '### Root Cause Analysis',
        repair.root_cause || repair.ai_explanation,
        '',
        '### Explanation of Changes',
        repair.explanation,
        '',
        '### Verification Results',
        ...verifications.map((v) => `- \`${v.command}\`: ${v.passed ? 'PASSED' : 'FAILED'} (exit ${v.exit_code})`),
        '',
        '> Generated by DeployMind AI. Requires human review before merge.',
      ].join('\n');

      const pr = await createGitHubRepairPullRequest({
        token: accessToken,
        repoFullName: repoConfig.repo_full_name,
        baseBranch: repoConfig.default_branch,
        repairBranch: repair.branch_name,
        title: repair.summary,
        body: prBody,
        files: files.map((f) => ({ filePath: f.file_path, content: f.proposed_content })),
      });

      db.prepare(
        `UPDATE repair_suggestions SET pr_number = ?, pr_url = ?, status = 'pr_created', updated_at = datetime('now') WHERE id = ?`
      ).run(pr.prNumber, pr.prUrl, repairId);

      recordAuditLog(userId, 'github.create_pr', 'repair', repairId, pr, req.ip);
      res.json(pr);
    } catch (err) {
      if (err instanceof GitHubApiError) {
        if (err.isRateLimit && err.retryAfterSeconds !== null) {
          res.setHeader('Retry-After', String(err.retryAfterSeconds));
        }
        res.status(err.status === 429 ? 429 : 502).json({ error: redactSecrets(err.message) });
        return;
      }
      console.error('[DeployMind] Create PR error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'PR creation failed' });
    }
  });

  // ============================================================================
  // Multi-User GitHub App & OAuth Integration
  // ============================================================================
  async function syncRepositoriesForUser(userId: number): Promise<number> {
    const installations = db
      .prepare('SELECT * FROM github_installations WHERE user_id = ? AND status = ?')
      .all(userId, 'active') as Array<{ id: number; installation_id: number }>;

    let syncedCount = 0;

    for (const inst of installations) {
      const minted = await createInstallationAccessToken(inst.installation_id);
      const repos = await listInstallationRepositories(minted.token);
      const seenRepoIds = new Set<number>();

      const upsertRepo = db.prepare(
        `INSERT INTO github_repositories
          (user_id, installation_row_id, installation_id, github_repo_id, full_name, name,
           owner_login, private, default_branch, html_url, description, language, last_synced_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
         ON CONFLICT(user_id, github_repo_id) DO UPDATE SET
           installation_row_id = excluded.installation_row_id,
           installation_id = excluded.installation_id,
           full_name = excluded.full_name,
           name = excluded.name,
           owner_login = excluded.owner_login,
           private = excluded.private,
           default_branch = excluded.default_branch,
           html_url = excluded.html_url,
           description = excluded.description,
           language = excluded.language,
           last_synced_at = datetime('now'),
           updated_at = datetime('now')`
      );

      for (const r of repos) {
        seenRepoIds.add(r.id);
        upsertRepo.run(
          userId,
          inst.id,
          inst.installation_id,
          r.id,
          r.full_name,
          r.name,
          r.owner.login,
          r.private ? 1 : 0,
          r.default_branch || 'main',
          r.html_url,
          r.description || '',
          r.language || ''
        );
        syncedCount++;
      }

      // Remove repos revoked from this installation for this user
      const existing = db
        .prepare('SELECT id, github_repo_id FROM github_repositories WHERE user_id = ? AND installation_id = ?')
        .all(userId, inst.installation_id) as Array<{ id: number; github_repo_id: number }>;
      for (const ex of existing) {
        if (!seenRepoIds.has(ex.github_repo_id)) {
          db.prepare('DELETE FROM github_repositories WHERE id = ? AND user_id = ?').run(ex.id, userId);
        }
      }

      db.prepare(`UPDATE github_installations SET last_synced_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(
        inst.id
      );
    }

    return syncedCount;
  }

  async function resolveRepoAccessToken(userId: number, installationId: number): Promise<string> {
    if (installationId > 0) {
      const inst = db
        .prepare('SELECT id FROM github_installations WHERE user_id = ? AND installation_id = ? AND status = ?')
        .get(userId, installationId, 'active');
      if (inst) {
        const minted = await createInstallationAccessToken(installationId);
        return minted.token;
      }
    }
    const conn = db
      .prepare('SELECT token_encrypted FROM github_connections WHERE user_id = ?')
      .get(userId) as { token_encrypted: string } | undefined;
    if (!conn) {
      throw new Error('No active GitHub App installation or user authorization found');
    }
    try {
      return decryptSecret(conn.token_encrypted);
    } catch {
      throw new Error('Stored GitHub authorization could not be decrypted. Please reconnect your GitHub account.');
    }
  }

  router.get('/github/connect', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const modeParam = req.query.mode === 'install' ? 'install' : 'oauth';
    const cfg = getGitHubAppConfig();
    const status = getGitHubConfigStatus();
    const callbackUrl = getGitHubCallbackUri();

    if (modeParam === 'install') {
      if (!status.appAuthConfigured) {
        res.status(400).json({
          error: `GitHub App configuration incomplete. Missing: ${status.missingVars.join(', ')}`,
          configStatus: status,
          callbackUrl,
        });
        return;
      }
      const { state, nonce } = createGitHubOAuthState(req.user!.id, 'install');
      res.cookie(GITHUB_STATE_COOKIE_NAME, nonce, getOAuthStateCookieOptions(req));
      const installUrl = `https://github.com/apps/${encodeURIComponent(cfg.appSlug)}/installations/new?state=${encodeURIComponent(state)}`;
      res.json({ url: installUrl, mode: 'install', callbackUrl, configStatus: status });
      return;
    }

    if (!status.oauthConfigured) {
      res.status(400).json({
        error: `GitHub OAuth configuration incomplete. Missing: ${status.missingVars.join(', ')}`,
        configStatus: status,
        callbackUrl,
      });
      return;
    }

    const { state, nonce } = createGitHubOAuthState(req.user!.id, 'oauth');
    res.cookie(GITHUB_STATE_COOKIE_NAME, nonce, getOAuthStateCookieOptions(req));

    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: callbackUrl,
      state,
    });
    res.json({
      url: `https://github.com/login/oauth/authorize?${params.toString()}`,
      mode: 'oauth',
      callbackUrl,
      configStatus: status,
    });
  });

  router.get(['/github/callback', '/github/callback/'], async (req: Request, res: Response) => {
    const errorParam = typeof req.query.error === 'string' ? req.query.error : undefined;
    const code = typeof req.query.code === 'string' ? req.query.code : undefined;
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    const installationIdRaw =
      typeof req.query.installation_id === 'string' ? parsePositiveIntId(req.query.installation_id) : null;

    const cookies = parseCookies(req.headers.cookie);
    const stateNonce = cookies[GITHUB_STATE_COOKIE_NAME];

    const stateCookieOpts = getOAuthStateCookieOptions(req);
    res.clearCookie(GITHUB_STATE_COOKIE_NAME, {
      httpOnly: true,
      secure: stateCookieOpts.secure,
      sameSite: stateCookieOpts.sameSite,
      path: '/api/github/callback',
    });

    const stateEntry = consumeGitHubOAuthState(state, stateNonce);
    if (errorParam || !stateEntry) {
      res
        .status(400)
        .type('html')
        .send(renderGitHubCallbackHtml(false, errorParam || 'Invalid or expired OAuth state'));
      return;
    }

    const userId = stateEntry.userId;

    try {
      let connectionId: number | null = null;
      let userToken: string | null = null;

      if (code) {
        const exchanged = await exchangeOAuthCodeForUserToken(code, getGitHubCallbackUri());
        userToken = exchanged.accessToken;
        const ghUser = await fetchGitHubUserIdentity(userToken);
        const encryptedToken = encryptSecret(userToken);

        db.prepare(
          `INSERT INTO github_connections
            (user_id, github_user_id, github_username, token_encrypted, scopes, avatar_url, auth_mode, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'github_app', datetime('now'))
           ON CONFLICT(user_id) DO UPDATE SET
             github_user_id = excluded.github_user_id,
             github_username = excluded.github_username,
             token_encrypted = excluded.token_encrypted,
             scopes = excluded.scopes,
             avatar_url = excluded.avatar_url,
             auth_mode = 'github_app',
             updated_at = datetime('now')`
        ).run(userId, ghUser.id, ghUser.login, encryptedToken, exchanged.scope || ghUser.scopes, ghUser.avatar_url);

        const connRow = db.prepare('SELECT id FROM github_connections WHERE user_id = ?').get(userId) as { id: number };
        connectionId = connRow.id;
      } else {
        const connRow = db.prepare('SELECT id, token_encrypted FROM github_connections WHERE user_id = ?').get(userId) as
          | { id: number; token_encrypted: string }
          | undefined;
        if (connRow) {
          connectionId = connRow.id;
          userToken = decryptSecret(connRow.token_encrypted);
        }
      }

      const cfg = getGitHubAppConfig();
      const hasAppCreds = Boolean(cfg.appId && cfg.privateKey);

      // Discover installations explicitly authorized for THIS GitHub user via their user token.
      let verifiedInstallationIds = new Set<number>();
      if (userToken && hasAppCreds) {
        const installations = await listUserAppInstallations(userToken).catch(() => []);
        verifiedInstallationIds = new Set(installations.map((inst) => inst.id));
        for (const inst of installations) {
          db.prepare(
            `INSERT INTO github_installations
              (user_id, connection_id, installation_id, account_login, account_type, account_avatar_url,
               repository_selection, permissions_json, status, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
             ON CONFLICT(user_id, installation_id) DO UPDATE SET
               connection_id = COALESCE(excluded.connection_id, github_installations.connection_id),
               account_login = excluded.account_login,
               repository_selection = excluded.repository_selection,
               permissions_json = excluded.permissions_json,
               status = excluded.status,
               updated_at = datetime('now')`
          ).run(
            userId,
            connectionId,
            inst.id,
            inst.account.login,
            inst.account.type,
            inst.account.avatar_url,
            inst.repository_selection,
            JSON.stringify(inst.permissions || {}),
            inst.suspended_at ? 'suspended' : 'active'
          );
        }
      }

      // Link explicit installation_id ONLY if verified to belong to this authenticated GitHub user.
      if (installationIdRaw && hasAppCreds) {
        if (!userToken || !verifiedInstallationIds.has(installationIdRaw)) {
          recordAuditLog(
            userId,
            'github.oauth_callback.rejected_installation',
            'github_installation',
            installationIdRaw,
            { reason: 'installation_not_authorized_for_user' },
            req.ip
          );
          res
            .status(403)
            .type('html')
            .send(
              renderGitHubCallbackHtml(
                false,
                'GitHub installation is not authorized for the connected GitHub account. Re-authorize via Connect GitHub first.'
              )
            );
          return;
        }
        const meta = await getInstallationMetadata(installationIdRaw);
        db.prepare(
          `INSERT INTO github_installations
            (user_id, connection_id, installation_id, account_login, account_type, account_avatar_url,
             repository_selection, permissions_json, status, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(user_id, installation_id) DO UPDATE SET
             connection_id = COALESCE(excluded.connection_id, github_installations.connection_id),
             account_login = excluded.account_login,
             account_type = excluded.account_type,
             account_avatar_url = excluded.account_avatar_url,
             repository_selection = excluded.repository_selection,
             permissions_json = excluded.permissions_json,
             status = excluded.status,
             updated_at = datetime('now')`
        ).run(
          userId,
          connectionId,
          meta.id,
          meta.account.login,
          meta.account.type,
          meta.account.avatar_url,
          meta.repository_selection,
          JSON.stringify(meta.permissions || {}),
          meta.suspended_at ? 'suspended' : 'active'
        );
      }

      if (userToken && hasAppCreds) {
        await syncRepositoriesForUser(userId);
      }

      recordAuditLog(
        userId,
        'github.oauth_callback',
        'github_connection',
        installationIdRaw || userId,
        { hasCode: Boolean(code), installationId: installationIdRaw },
        req.ip
      );

      res.type('html').send(renderGitHubCallbackHtml(true, 'GitHub connected successfully'));
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : 'GitHub callback processing failed');
      res.status(500).type('html').send(renderGitHubCallbackHtml(false, msg));
    }
  });

  router.get('/github/connections', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const connection = db
      .prepare(
        'SELECT id, github_user_id, github_username, scopes, avatar_url, auth_mode, connected_at, updated_at FROM github_connections WHERE user_id = ?'
      )
      .get(userId);
    const installations = db
      .prepare(
        `SELECT gi.*,
          (SELECT COUNT(*) FROM github_repositories gr WHERE gr.user_id = gi.user_id AND gr.installation_id = gi.installation_id) AS repo_count
         FROM github_installations gi
         WHERE gi.user_id = ?
         ORDER BY gi.id DESC`
      )
      .all(userId);
    const repoCountRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM github_repositories WHERE user_id = ?')
      .get(userId) as { cnt: number };

    res.json({
      connected: Boolean(connection || installations.length > 0),
      connection: connection || null,
      installations,
      authorizedRepoCount: repoCountRow.cnt,
      configStatus: getGitHubConfigStatus(),
      callbackUrl: getGitHubCallbackUri(),
    });
  });

  router.get('/github/status', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const conn = db
      .prepare('SELECT github_username, scopes, avatar_url, connected_at FROM github_connections WHERE user_id = ?')
      .get(req.user!.id);
    res.json({
      connected: Boolean(conn),
      connection: conn || null,
      configStatus: getGitHubConfigStatus(),
    });
  });

  router.post('/github/disconnect', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const { installationId } = (req.body || {}) as { installationId?: number };

    if (installationId) {
      const inst = db
        .prepare('SELECT id FROM github_installations WHERE user_id = ? AND installation_id = ?')
        .get(userId, installationId);
      if (!inst) {
        res.status(404).json({ error: 'Installation not found for this user' });
        return;
      }
      db.prepare('DELETE FROM github_repositories WHERE user_id = ? AND installation_id = ?').run(
        userId,
        installationId
      );
      db.prepare('DELETE FROM github_installations WHERE user_id = ? AND installation_id = ?').run(
        userId,
        installationId
      );
      recordAuditLog(userId, 'github.disconnect_installation', 'github_installation', installationId, {}, req.ip);
      res.json({ ok: true });
      return;
    }

    const conn = db
      .prepare('SELECT token_encrypted FROM github_connections WHERE user_id = ?')
      .get(userId) as { token_encrypted: string } | undefined;
    if (conn) {
      try {
        const token = decryptSecret(conn.token_encrypted);
        await revokeGitHubOAuthGrant(token);
      } catch {
        // Best-effort remote OAuth revocation
      }
    }

    db.prepare('DELETE FROM github_repositories WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM github_installations WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM github_connections WHERE user_id = ?').run(userId);
    recordAuditLog(userId, 'github.disconnect', 'github_connection', userId, {}, req.ip);
    res.json({ ok: true });
  });

  router.delete('/github/disconnect', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const conn = db
      .prepare('SELECT token_encrypted FROM github_connections WHERE user_id = ?')
      .get(userId) as { token_encrypted: string } | undefined;
    if (conn) {
      try {
        const token = decryptSecret(conn.token_encrypted);
        await revokeGitHubOAuthGrant(token);
      } catch {
        // Best-effort remote OAuth revocation
      }
    }
    db.prepare('DELETE FROM github_repositories WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM github_installations WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM github_connections WHERE user_id = ?').run(userId);
    recordAuditLog(userId, 'github.disconnect', 'github_connection', userId, {}, req.ip);
    res.json({ ok: true });
  });

  router.get('/github/repositories', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const userId = req.user!.id;
      const shouldSync = req.query.sync === 'true';

      if (shouldSync) {
        const installations = db
          .prepare('SELECT id FROM github_installations WHERE user_id = ? AND status = ?')
          .all(userId, 'active');

        if (installations.length > 0) {
          await syncRepositoriesForUser(userId);
        } else {
          const conn = db
            .prepare('SELECT token_encrypted FROM github_connections WHERE user_id = ?')
            .get(userId) as { token_encrypted: string } | undefined;
          if (conn) {
            const token = decryptSecret(conn.token_encrypted);
            const oauthRepos = await listUserOAuthRepositories(token);
            const upsert = db.prepare(
              `INSERT INTO github_repositories
                (user_id, installation_id, github_repo_id, full_name, name, owner_login, private,
                 default_branch, html_url, description, language, last_synced_at, updated_at)
               VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
               ON CONFLICT(user_id, github_repo_id) DO UPDATE SET
                 full_name = excluded.full_name,
                 name = excluded.name,
                 owner_login = excluded.owner_login,
                 private = excluded.private,
                 default_branch = excluded.default_branch,
                 html_url = excluded.html_url,
                 description = excluded.description,
                 language = excluded.language,
                 last_synced_at = datetime('now'),
                 updated_at = datetime('now')`
            );
            const seenOAuthIds = new Set<number>();
            for (const r of oauthRepos) {
              seenOAuthIds.add(r.id);
              upsert.run(
                userId,
                r.id,
                r.full_name,
                r.name,
                r.owner.login,
                r.private ? 1 : 0,
                r.default_branch || 'main',
                r.html_url,
                r.description || '',
                r.language || ''
              );
            }
            const existingOAuth = db
              .prepare('SELECT id, github_repo_id FROM github_repositories WHERE user_id = ? AND installation_id = 0')
              .all(userId) as Array<{ id: number; github_repo_id: number }>;
            for (const ex of existingOAuth) {
              if (!seenOAuthIds.has(ex.github_repo_id)) {
                db.prepare('DELETE FROM github_repositories WHERE id = ? AND user_id = ?').run(ex.id, userId);
              }
            }
          }
        }
      }

      const repositories = db
        .prepare(
          `SELECT gr.*, p.status AS project_status, p.last_analyzed_at,
            (SELECT COUNT(*) FROM detected_issues d WHERE d.project_id = gr.linked_project_id) AS issue_count
           FROM github_repositories gr
           LEFT JOIN projects p ON p.id = gr.linked_project_id AND p.user_id = gr.user_id
           WHERE gr.user_id = ?
           ORDER BY gr.full_name ASC`
        )
        .all(userId);

      res.json({ repositories });
    } catch (err) {
      if (err instanceof GitHubApiError && err.isRateLimit) {
        if (err.retryAfterSeconds !== null) {
          res.setHeader('Retry-After', String(err.retryAfterSeconds));
        }
        res.status(429).json({ error: redactSecrets(err.message) });
        return;
      }
      res.status(502).json({ error: redactSecrets(err instanceof Error ? err.message : 'Failed to list authorized repositories') });
    }
  });

  router.get('/github/repositories/:id/branches', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const repoRowId = parsePositiveIntId(req.params.id);
      if (!repoRowId) {
        res.status(400).json({ error: 'Invalid repository ID' });
        return;
      }
      const userId = req.user!.id;
      const repo = db
        .prepare('SELECT * FROM github_repositories WHERE id = ? AND user_id = ?')
        .get(repoRowId, userId) as
        | {
            id: number;
            installation_id: number;
            full_name: string;
            default_branch: string;
            linked_project_id: number | null;
          }
        | undefined;

      if (!repo) {
        res.status(404).json({ error: 'Repository not found or access denied' });
        return;
      }

      const token = await resolveRepoAccessToken(userId, repo.installation_id);
      const details = await listRepoBranchesCommitsWorkflows(token, repo.full_name);

      const tasks = repo.linked_project_id
        ? db
            .prepare('SELECT * FROM agent_tasks WHERE project_id = ? AND user_id = ? ORDER BY id DESC LIMIT 10')
            .all(repo.linked_project_id, userId)
        : [];
      const repairs = repo.linked_project_id
        ? db
            .prepare('SELECT * FROM repair_suggestions WHERE project_id = ? ORDER BY id DESC LIMIT 15')
            .all(repo.linked_project_id)
        : [];

      res.json({
        repository: repo,
        ...details,
        tasks,
        repairs,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to inspect repository branches' });
    }
  });

  router.post('/github/repositories/:id/analyze', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const repoRowId = parsePositiveIntId(req.params.id);
      if (!repoRowId) {
        res.status(400).json({ error: 'Invalid repository ID' });
        return;
      }
      const userId = req.user!.id;
      const repo = db
        .prepare('SELECT * FROM github_repositories WHERE id = ? AND user_id = ?')
        .get(repoRowId, userId) as
        | {
            id: number;
            installation_id: number;
            full_name: string;
            default_branch: string;
            html_url: string;
            description: string;
            linked_project_id: number | null;
          }
        | undefined;

      if (!repo) {
        res.status(404).json({ error: 'Repository not found or access denied' });
        return;
      }

      let branch: string;
      try {
        branch = validateBranchName(String((req.body as { branch?: string })?.branch || repo.default_branch || 'main'));
      } catch (branchErr) {
        res.status(400).json({ error: branchErr instanceof Error ? branchErr.message : 'Invalid branch name' });
        return;
      }

      const token = await resolveRepoAccessToken(userId, repo.installation_id);

      let projectId = repo.linked_project_id;
      let projDir: string;

      if (projectId) {
        const existingProj = db
          .prepare('SELECT id, workspace_path FROM projects WHERE id = ? AND user_id = ?')
          .get(projectId, userId) as { id: number; workspace_path: string } | undefined;
        if (existingProj) {
          projDir = existingProj.workspace_path;
        } else {
          projectId = null;
          projDir = path.join(workspaceRoot, `user_${userId}`, `gh_${repo.id}_${Date.now()}`);
        }
      } else {
        projDir = path.join(workspaceRoot, `user_${userId}`, `gh_${repo.id}_${Date.now()}`);
      }

      // Download into temp staging and swap only on success so existing workspaces are preserved on error.
      const fileCount = await downloadGitHubArchiveToWorkspace(token, repo.full_name, branch, projDir);

      if (!projectId) {
        const inserted = db
          .prepare(
            `INSERT INTO projects
              (user_id, name, description, source_type, workspace_path, default_branch, status, github_repo_row_id)
             VALUES (?, ?, ?, 'github', ?, ?, 'ready', ?)`
          )
          .run(
            userId,
            repo.full_name,
            repo.description || `GitHub repository (${repo.full_name})`,
            projDir,
            branch,
            repo.id
          );
        projectId = Number(inserted.lastInsertRowid);

        db.prepare(
          `INSERT INTO repository_configurations (project_id, repo_full_name, repo_url, default_branch, installation_id)
           VALUES (?, ?, ?, ?, ?)`
        ).run(projectId, repo.full_name, repo.html_url, branch, repo.installation_id || null);

        db.prepare('UPDATE github_repositories SET linked_project_id = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
          projectId,
          repo.id
        );
      } else {
        db.prepare(`UPDATE projects SET default_branch = ?, updated_at = datetime('now') WHERE id = ?`).run(
          branch,
          projectId
        );
        db.prepare(
          `UPDATE repository_configurations SET default_branch = ?, updated_at = datetime('now') WHERE project_id = ?`
        ).run(branch, projectId);
      }

      recordAuditLog(userId, 'github.analyze_repo', 'github_repository', repo.id, {
        fullName: repo.full_name,
        branch,
        files: fileCount,
      }, req.ip);

      const taskId = await runProjectAnalysisPipeline(projectId, userId);
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
      res.status(201).json({ project, taskId, importedFiles: fileCount, repositoryId: repo.id });
    } catch (err) {
      if (err instanceof ArchiveLimitError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      if (err instanceof GitHubApiError) {
        if (err.isRateLimit && err.retryAfterSeconds !== null) {
          res.setHeader('Retry-After', String(err.retryAfterSeconds));
        }
        const status = err.status === 429 ? 429 : err.status === 404 ? 404 : 502;
        res.status(status).json({ error: redactSecrets(err.message) });
        return;
      }
      console.error('[DeployMind] Repository analyze error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Repository analysis failed' });
    }
  });

  router.post('/github/webhook', async (req: Request, res: Response) => {
    const secret = process.env.GITHUB_WEBHOOK_SECRET || '';
    const sig = req.headers['x-hub-signature-256'] as string | undefined;
    const rawBuf =
      (req as Request & { rawBody?: Buffer }).rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');

    if (!secret) {
      res.status(503).json({ error: 'GITHUB_WEBHOOK_SECRET is not configured on the server' });
      return;
    }
    if (!verifyGitHubWebhookSignature(rawBuf, sig, secret)) {
      res.status(401).json({ error: 'Invalid webhook signature' });
      return;
    }

    const deliveryId = String(req.headers['x-github-delivery'] || '').trim();
    const eventType = String(req.headers['x-github-event'] || 'ping');

    if (deliveryId) {
      const duplicate = db.prepare('SELECT id FROM webhook_deliveries WHERE delivery_id = ?').get(deliveryId);
      if (duplicate) {
        res.json({ received: true, duplicate: true, deliveryId });
        return;
      }
    }

    const body = (req.body || {}) as {
      action?: string;
      installation?: {
        id: number;
        account?: { login: string; type: string; avatar_url?: string };
        repository_selection?: string;
        permissions?: Record<string, string>;
      };
      repositories_added?: Array<{ id: number; name: string; full_name: string; private: boolean; html_url?: string }>;
      repositories_removed?: Array<{ id: number }>;
      repository?: { id: number; full_name: string; default_branch?: string; html_url?: string };
      workflow_run?: { id: number; name: string; conclusion: string | null; head_branch: string; head_sha: string };
      ref?: string;
    };

    const installationId = body.installation?.id ?? null;
    const repoFullName = body.repository?.full_name ?? null;

    if (deliveryId) {
      db.prepare(
        `INSERT INTO webhook_deliveries (delivery_id, event_type, installation_id, repo_full_name, payload_summary)
         VALUES (?, ?, ?, ?, ?)`
      ).run(deliveryId, eventType, installationId, repoFullName, body.action || '');
    }

    try {
      if (eventType === 'installation' && installationId) {
        if (body.action === 'deleted') {
          db.prepare('DELETE FROM github_repositories WHERE installation_id = ?').run(installationId);
          db.prepare("UPDATE github_installations SET status = 'disconnected', updated_at = datetime('now') WHERE installation_id = ?").run(
            installationId
          );
        } else if (body.action === 'suspend') {
          db.prepare("UPDATE github_installations SET status = 'suspended', updated_at = datetime('now') WHERE installation_id = ?").run(
            installationId
          );
        } else if (body.action === 'unsuspend') {
          db.prepare("UPDATE github_installations SET status = 'active', updated_at = datetime('now') WHERE installation_id = ?").run(
            installationId
          );
        }
      }

      if (eventType === 'installation_repositories' && installationId) {
        const linkedInstallations = db
          .prepare('SELECT id, user_id FROM github_installations WHERE installation_id = ? AND status = ?')
          .all(installationId, 'active') as Array<{ id: number; user_id: number }>;

        for (const inst of linkedInstallations) {
          for (const added of body.repositories_added || []) {
            const ownerLogin = added.full_name.split('/')[0] || '';
            db.prepare(
              `INSERT INTO github_repositories
                (user_id, installation_row_id, installation_id, github_repo_id, full_name, name,
                 owner_login, private, html_url, last_synced_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(user_id, github_repo_id) DO UPDATE SET
                 full_name = excluded.full_name,
                 last_synced_at = datetime('now')`
            ).run(
              inst.user_id,
              inst.id,
              installationId,
              added.id,
              added.full_name,
              added.name,
              ownerLogin,
              added.private ? 1 : 0,
              added.html_url || `https://github.com/${added.full_name}`
            );
          }
          for (const removed of body.repositories_removed || []) {
            db.prepare('DELETE FROM github_repositories WHERE user_id = ? AND github_repo_id = ?').run(
              inst.user_id,
              removed.id
            );
          }
        }
      }

      if (eventType === 'workflow_run' && body.action === 'completed' && body.workflow_run && repoFullName) {
        const isFailure = body.workflow_run.conclusion === 'failure' || body.workflow_run.conclusion === 'timed_out';
        if (isFailure) {
          const matchingRepos = db
            .prepare(
              `SELECT gr.id, gr.user_id, gr.installation_id, gr.linked_project_id
               FROM github_repositories gr
               JOIN github_installations gi ON gi.user_id = gr.user_id AND gi.installation_id = gr.installation_id
               WHERE gr.full_name = ? AND gi.status = 'active'`
            )
            .all(repoFullName) as Array<{
            id: number;
            user_id: number;
            installation_id: number;
            linked_project_id: number | null;
          }>;

          for (const target of matchingRepos) {
            let jobSummary = `Workflow "${body.workflow_run.name}" failed on branch ${body.workflow_run.head_branch}.`;
            try {
              const minted = await createInstallationAccessToken(target.installation_id);
              const details = await fetchWorkflowRunJobDetails(minted.token, repoFullName, body.workflow_run.id);
              jobSummary = `${jobSummary}\n${details}`;
            } catch {
              // Keep base failure summary if GitHub App credentials are absent during test
            }

            if (target.linked_project_id) {
              db.prepare(
                `INSERT INTO detected_issues
                  (project_id, issue_code, title, category, severity, error_message, root_cause, ai_explanation, suggested_solution, confidence, repair_status)
                 VALUES (?, ?, ?, 'cicd_workflow', 'High', ?, ?, ?, 'Inspect failed workflow steps and generate a repair patch.', 82, 'open')`
              ).run(
                target.linked_project_id,
                `GHA-FAIL-${body.workflow_run.id}`,
                `Failed workflow: ${body.workflow_run.name}`,
                jobSummary,
                `GitHub Actions workflow run #${body.workflow_run.id} failed on ${body.workflow_run.head_branch}.`,
                jobSummary
              );

              db.prepare(
                `UPDATE repository_configurations SET last_workflow_status = 'failure', last_commit_sha = ?, updated_at = datetime('now') WHERE project_id = ?`
              ).run(body.workflow_run.head_sha, target.linked_project_id);
            }

            db.prepare(
              `INSERT INTO notifications (user_id, title, message, severity, link)
               VALUES (?, ?, ?, 'warning', ?)`
            ).run(
              target.user_id,
              `Workflow failure in ${repoFullName}`,
              jobSummary.slice(0, 240),
              `/repositories/${target.id}`
            );
          }
        }
      }

      if ((eventType === 'push' || eventType === 'pull_request') && repoFullName) {
        const linked = db
          .prepare('SELECT user_id, id FROM github_repositories WHERE full_name = ?')
          .all(repoFullName) as Array<{ user_id: number; id: number }>;
        for (const item of linked) {
          db.prepare(
            `INSERT INTO notifications (user_id, title, message, severity, link)
             VALUES (?, ?, ?, 'info', ?)`
          ).run(
            item.user_id,
            `GitHub ${eventType}: ${repoFullName}`,
            `Received ${eventType}${body.action ? ` (${body.action})` : ''} event.`,
            `/repositories/${item.id}`
          );
        }
      }
    } catch (err) {
      recordAuditLog(null, `github.webhook.${eventType}.error`, 'webhook', repoFullName, {
        error: err instanceof Error ? err.message : 'webhook processing error',
      });
    }

    recordAuditLog(null, `github.webhook.${eventType}`, 'webhook', repoFullName, {
      eventType,
      action: body.action || null,
      deliveryId: deliveryId || null,
    }, req.ip);

    res.json({ received: true, event: eventType, repository: repoFullName, deliveryId: deliveryId || null });
  });

  router.get('/admin/stats', requireAuth, requireRole('admin'), (_req: AuthenticatedRequest, res: Response) => {
    const users = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
    const installations = (db.prepare('SELECT COUNT(*) AS cnt FROM github_installations').get() as { cnt: number }).cnt;
    res.json({ users, installations });
  });

  // ============================================================================
  // Deployment Intelligence
  // ============================================================================
  router.get('/deployments', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const rows = db
      .prepare(
        `SELECT dc.*, p.name AS project_name
         FROM deployment_configurations dc
         JOIN projects p ON p.id = dc.project_id
         WHERE ${accessClause}
         ORDER BY dc.analyzed_at DESC`
      )
      .all(userId, userId, userId);
    res.json({ deployments: rows });
  });

  router.post('/projects/:id/deployment/analyze', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const projectId = Number(req.params.id);
      if (!assertProjectAccess(projectId, req.user!.id, 'write', res)) return;
      const taskId = await runProjectAnalysisPipeline(projectId, req.user!.id);
      const deployment = db.prepare('SELECT * FROM deployment_configurations WHERE project_id = ?').get(projectId);
      const checks = db.prepare('SELECT * FROM deployment_checks WHERE project_id = ?').all(projectId);
      res.json({ taskId, deployment, checks });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Deployment analysis failed' });
    }
  });

  router.get('/projects/:id/deployment', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const projectId = Number(req.params.id);
    if (!assertProjectAccess(projectId, req.user!.id, 'read', res)) return;
    const deployment = db.prepare('SELECT * FROM deployment_configurations WHERE project_id = ?').get(projectId);
    const checks = db.prepare('SELECT * FROM deployment_checks WHERE project_id = ?').all(projectId);
    res.json({ deployment, checks });
  });

  // ============================================================================
  // Production Monitoring
  // ============================================================================
  router.get('/monitoring', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const endpoints = db
      .prepare(
        `SELECT m.*, p.name AS project_name
         FROM monitoring_endpoints m
         LEFT JOIN projects p ON p.id = m.project_id
         WHERE m.user_id = ?
         ORDER BY m.id DESC`
      )
      .all(req.user!.id);
    res.json({ endpoints });
  });

  router.post('/monitoring', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { name, url, intervalSec = 60, timeoutMs = 5000, projectId = null } = req.body as {
        name?: string;
        url?: string;
        intervalSec?: number;
        timeoutMs?: number;
        projectId?: number | null;
      };
      if (!name?.trim() || !url?.trim()) {
        res.status(400).json({ error: 'Endpoint name and URL are required' });
        return;
      }

      await validateSafeMonitorUrl(url.trim());

      let validatedProjectId: number | null = null;
      if (projectId !== null && projectId !== undefined) {
        const ownedProj = db
          .prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
          .get(Number(projectId), req.user!.id) as { id: number } | undefined;
        if (!ownedProj) {
          res.status(404).json({ error: 'Target project not found' });
          return;
        }
        validatedProjectId = ownedProj.id;
      }

      const safeInterval = Math.max(30, Math.min(3600, Number(intervalSec) || 60));
      const safeTimeout = Math.max(1000, Math.min(15000, Number(timeoutMs) || 5000));

      const inserted = db
        .prepare(
          `INSERT INTO monitoring_endpoints (project_id, user_id, name, url, interval_sec, timeout_ms)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(validatedProjectId, req.user!.id, name.trim(), url.trim(), safeInterval, safeTimeout);
      const endpointId = Number(inserted.lastInsertRowid);

      const probe = await probeEndpoint(endpointId);
      const endpoint = db.prepare('SELECT * FROM monitoring_endpoints WHERE id = ?').get(endpointId);
      recordAuditLog(req.user!.id, 'monitoring.create', 'monitoring_endpoint', endpointId, { url: url.trim() }, req.ip);

      res.status(201).json({ endpoint, initialProbe: probe });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register monitoring endpoint' });
    }
  });

  router.post('/monitoring/:id/probe', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const endpointId = parsePositiveIntId(req.params.id);
      if (!endpointId) {
        res.status(400).json({ error: 'Invalid monitoring endpoint ID' });
        return;
      }
      const ep = db
        .prepare('SELECT id FROM monitoring_endpoints WHERE id = ? AND user_id = ?')
        .get(endpointId, req.user!.id);
      if (!ep) {
        res.status(404).json({ error: 'Monitoring endpoint not found' });
        return;
      }
      const outcome = await probeEndpoint(endpointId);
      const endpoint = db.prepare('SELECT * FROM monitoring_endpoints WHERE id = ?').get(endpointId);
      res.json({ endpoint, probe: outcome });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Probe failed' });
    }
  });

  router.get('/monitoring/:id/history', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const endpointId = parsePositiveIntId(req.params.id);
    if (!endpointId) {
      res.status(400).json({ error: 'Invalid monitoring endpoint ID' });
      return;
    }
    const ep = db
      .prepare('SELECT * FROM monitoring_endpoints WHERE id = ? AND user_id = ?')
      .get(endpointId, req.user!.id);
    if (!ep) {
      res.status(404).json({ error: 'Monitoring endpoint not found' });
      return;
    }
    const history = db
      .prepare('SELECT * FROM monitoring_results WHERE endpoint_id = ? ORDER BY id DESC LIMIT 40')
      .all(endpointId);
    res.json({ endpoint: ep, history });
  });

  router.delete('/monitoring/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const endpointId = parsePositiveIntId(req.params.id);
    if (!endpointId) {
      res.status(400).json({ error: 'Invalid monitoring endpoint ID' });
      return;
    }
    const result = db
      .prepare('DELETE FROM monitoring_endpoints WHERE id = ? AND user_id = ?')
      .run(endpointId, req.user!.id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Monitoring endpoint not found' });
      return;
    }
    res.json({ ok: true });
  });

  // ============================================================================
  // AI Agent Status, Tasks & Security Center / Audit Logs / LLM Settings
  // ============================================================================
  router.get('/agent/status', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const defaults = getDefaultLLMConfig();
    const row = db
      .prepare('SELECT provider, ollama_base_url, ollama_model, gemini_model FROM llm_settings WHERE user_id = ?')
      .get(userId) as
      | { provider: string; ollama_base_url: string; ollama_model: string; gemini_model: string }
      | undefined;

    const config: LLMConfig = row
      ? {
          provider: row.provider === 'gemini' ? 'gemini' : row.provider === 'auto' ? 'auto' : 'ollama',
          ollamaBaseUrl: row.ollama_base_url || defaults.ollamaBaseUrl,
          ollamaModel: row.ollama_model || defaults.ollamaModel,
          geminiModel: row.gemini_model || defaults.geminiModel,
        }
      : defaults;

    const llmHealth = await checkLLMHealth(config);
    const activeTasks = db
      .prepare("SELECT * FROM agent_tasks WHERE user_id = ? AND status = 'running' ORDER BY id DESC")
      .all(userId);

    res.json({ llmHealth, config, activeTasks });
  });

  router.put('/settings/llm', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const { provider, ollamaBaseUrl, ollamaModel, geminiModel } = (req.body || {}) as Partial<LLMConfig>;
    const defaults = getDefaultLLMConfig();
    const safeProvider = provider === 'gemini' ? 'gemini' : provider === 'auto' ? 'auto' : 'ollama';

    let validatedOllamaUrl = defaults.ollamaBaseUrl;
    if (typeof ollamaBaseUrl === 'string' && ollamaBaseUrl.trim()) {
      try {
        validatedOllamaUrl = validateOllamaUrl(ollamaBaseUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Ollama Base URL' });
        return;
      }
    }

    db.prepare(
      `INSERT INTO llm_settings (user_id, provider, ollama_base_url, ollama_model, gemini_model)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         provider = excluded.provider,
         ollama_base_url = excluded.ollama_base_url,
         ollama_model = excluded.ollama_model,
         gemini_model = excluded.gemini_model,
         updated_at = datetime('now')`
    ).run(
      req.user!.id,
      safeProvider,
      validatedOllamaUrl,
      (typeof ollamaModel === 'string' ? ollamaModel : defaults.ollamaModel).trim().slice(0, 120),
      (typeof geminiModel === 'string' ? geminiModel : defaults.geminiModel).trim().slice(0, 120)
    );

    recordAuditLog(req.user!.id, 'settings.llm_update', 'llm_settings', req.user!.id, { provider: safeProvider }, req.ip);
    res.json({ ok: true });
  });

  router.get('/agent/tasks', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const tasks = db
      .prepare(
        `SELECT t.*, p.name AS project_name
         FROM agent_tasks t
         JOIN projects p ON p.id = t.project_id
         WHERE ${accessClause}
         ORDER BY t.id DESC LIMIT 30`
      )
      .all(userId, userId, userId);
    res.json({ tasks });
  });

  router.get('/agent/tasks/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const taskId = parsePositiveIntId(req.params.id);
    if (!taskId) {
      res.status(400).json({ error: 'Invalid task ID' });
      return;
    }
    const userId = req.user!.id;
    const task = db
      .prepare(
        `SELECT t.*, p.name AS project_name
         FROM agent_tasks t
         JOIN projects p ON p.id = t.project_id
         WHERE t.id = ? AND ${accessClause}`
      )
      .get(taskId, userId, userId, userId);
    if (!task) {
      res.status(404).json({ error: 'Task not found' });
      return;
    }
    const executions = db
      .prepare('SELECT * FROM agent_executions WHERE task_id = ? ORDER BY id ASC')
      .all(taskId);
    res.json({ task, executions });
  });

  router.get('/security/audit-logs', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const logs =
      req.user!.role === 'admin'
        ? db.prepare('SELECT * FROM audit_logs WHERE user_id = ? OR user_id IS NULL ORDER BY id DESC LIMIT 200').all(req.user!.id)
        : db.prepare('SELECT * FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(req.user!.id);
    const localTestExecEnabled =
      process.env.NODE_ENV !== 'production' && process.env.DEPLOYMIND_ENABLE_LOCAL_TEST_EXECUTION === 'true';
    res.json({
      logs,
      guardrails: {
        sandboxCommandAllowlist: localTestExecEnabled
          ? ['python -m py_compile', 'node --check', 'git', 'python -m unittest (local opt-in)', 'node --test (local opt-in)']
          : ['python -m py_compile', 'node --check', 'git'],
        sandboxExecutionMode: localTestExecEnabled ? 'local-opt-in-non-containerized' : 'static-analysis-only',
        untrustedCodeExecutionDisabled: !localTestExecEnabled,
        shellExecutionDisabled: true,
        secretRedactionEnabled: true,
        promptInjectionDelimiting: true,
        ssrfProtectionEnabled: true,
        persistentEncryptionConfigured: isPersistentEncryptionConfigured(),
        maxRepairAttempts: Number(process.env.MAX_REPAIR_ATTEMPTS || 3),
        commandTimeoutMs: Number(process.env.COMMAND_TIMEOUT_MS || 20000),
      },
    });
  });

  registerPlatformRoutes(router);

  return router;
}
