import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import AdmZip from 'adm-zip';

process.env.NODE_ENV = 'test';
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'deploymind-test-'));
process.env.DEPLOYMIND_DB_PATH = path.join(tmpBase, 'test.db');
process.env.DEPLOYMIND_WORKSPACE_DIR = path.join(tmpBase, 'workspaces');

const { createServer } = await import('../../server.ts');
const { redactSecrets, resolveSafePath, validateSafeMonitorUrl } = await import('../security/guardrails.ts');
const { analyzeDeploymentTargets } = await import('../deployment/adapters.ts');

test('Security guardrails redact secrets and block path traversal & SSRF', async () => {
  const sampleLog = 'ERROR token=ghp_1234567890abcdef1234567890abcdef key=AIzaSyA1234567890123456789012345';
  const redacted = redactSecrets(sampleLog);
  assert.ok(!redacted.includes('ghp_1234567890'));
  assert.ok(!redacted.includes('AIzaSyA1234567890'));

  assert.throws(() => resolveSafePath('/tmp/workspace', '../../etc/passwd'), /Path traversal blocked/);
  assert.equal(resolveSafePath('/tmp/workspace', 'src/app.py'), path.resolve('/tmp/workspace/src/app.py'));

  await assert.rejects(() => validateSafeMonitorUrl('http://127.0.0.1:8080/health'), /blocked/i);
  await assert.rejects(() => validateSafeMonitorUrl('http://169.254.169.254/latest/meta-data/'), /blocked/i);
  await assert.rejects(() => validateSafeMonitorUrl('ftp://example.com'), /http/i);
});

test('Deployment adapters detect multiple providers and flag ambiguity', () => {
  const wsDir = path.join(tmpBase, 'deploy-sample');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'vercel.json'), '{"buildCommand": "npm run build"}');
  fs.writeFileSync(path.join(wsDir, 'Dockerfile'), 'FROM node:22-alpine\nCMD ["node", "index.js"]');
  fs.writeFileSync(path.join(wsDir, 'render.yaml'), 'services:\n  - type: web\n    name: demo');

  const report = analyzeDeploymentTargets(wsDir, ['vercel.json', 'Dockerfile', 'render.yaml'], ['DATABASE_URL']);
  assert.ok(report.detectedProviders.includes('Vercel'));
  assert.ok(report.detectedProviders.includes('Docker'));
  assert.ok(report.detectedProviders.includes('Render'));
  assert.ok(report.ambiguityNotes.includes('Multiple deployment configurations detected'));
  assert.ok(report.warnings.some((w) => w.includes('non-root USER')));
});

test('End-to-end API flow: register -> upload ZIP -> detect issue -> repair diff -> verify', async () => {
  const { server } = await createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    // 1. Register user (without sample provisioning for clean isolation)
    const regRes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'architect@deploymind.test',
        name: 'Lead Architect',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(regRes.status, 201);
    const regData = (await regRes.json()) as { token: string; user: { email: string } };
    assert.ok(regData.token);
    assert.equal(regData.user.email, 'architect@deploymind.test');

    const authHeaders = {
      Authorization: `Bearer ${regData.token}`,
    };

    // 2. Build a real ZIP archive containing vulnerable Python code + valid unit test
    const zip = new AdmZip();
    zip.addFile(
      'app.py',
      Buffer.from(
        [
          'import subprocess',
          '',
          'def add(a: int, b: int) -> int:',
          '    return a + b',
          '',
          'def ping(host: str) -> str:',
          '    res = subprocess.run(["echo", host], capture_output=True, text=True, shell=True)',
          '    return res.stdout.strip()',
        ].join('\n')
      )
    );
    zip.addFile(
      'test_app.py',
      Buffer.from(
        [
          'import unittest',
          'from app import add',
          '',
          'class TestApp(unittest.TestCase):',
          '    def test_add(self):',
          '        self.assertEqual(add(2, 3), 5)',
          '',
          'if __name__ == "__main__":',
          '    unittest.main()',
        ].join('\n')
      )
    );
    zip.addFile('fly.toml', Buffer.from('app = "test-service"\n[http_service]\n  internal_port = 8080\n'));

    const form = new FormData();
    form.append('name', 'Test Python Repo');
    form.append('archive', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'repo.zip');

    const uploadRes = await fetch(`${baseUrl}/projects/upload-zip`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    assert.equal(uploadRes.status, 201);
    const uploadData = (await uploadRes.json()) as { project: { id: number }; extractedFiles: number };
    assert.equal(uploadData.extractedFiles, 3);

    // 3. Verify Python AST detected shell=True and Fly.io deployment adapter matched
    const detailRes = await fetch(`${baseUrl}/projects/${uploadData.project.id}`, { headers: authHeaders });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as {
      issues: Array<{ id: number; title: string }>;
      deployment: { provider: string };
    };
    assert.ok(detail.issues.some((i) => i.title.includes('shell=True')));
    assert.equal(detail.deployment.provider, 'Fly.io');

    // 4. Generate repair proposal
    const issueId = detail.issues[0].id;
    const repairRes = await fetch(`${baseUrl}/issues/${issueId}/repair`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(repairRes.status, 201);
    const repairData = (await repairRes.json()) as {
      repair: { id: number; branch_name: string };
      files: Array<{ diff_text: string }>;
    };
    assert.ok(repairData.repair.branch_name.startsWith('deploymind/fix-'));
    assert.ok(repairData.files[0].diff_text.includes('shell=False'));

    // 5. Approve & verify repair: syntax check runs safely, while untrusted unittest execution
    // is disabled by default without a container/microVM sandbox (must NOT falsely mark verified).
    const approveRes = await fetch(`${baseUrl}/repairs/${repairData.repair.id}/approve`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(approveRes.status, 200);
    const approveData = (await approveRes.json()) as {
      allPassed: boolean;
      status: string;
      commitSha: string | null;
      verificationResults: Array<{ command: string; passed: number }>;
    };
    assert.equal(approveData.allPassed, false);
    assert.equal(approveData.status, 'unverified');
    assert.ok(approveData.commitSha);
    assert.ok(approveData.verificationResults.some((v) => v.command.includes('py_compile') && v.passed === 1));
    assert.ok(approveData.verificationResults.some((v) => v.command === 'sandbox-test-execution' && v.passed === 0));

    // 6. Verify monitoring SSRF endpoint protection rejects localhost URLs
    const ssrfRes = await fetch(`${baseUrl}/monitoring`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Internal', url: 'http://127.0.0.1:3000/api/health' }),
    });
    assert.equal(ssrfRes.status, 400);

    // 7. Verify login works with created account & overview returns real metrics
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'architect@deploymind.test', password: 'StrongPassword123!' }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = (await loginRes.json()) as { token: string };

    const overviewRes = await fetch(`${baseUrl}/overview`, {
      headers: { Authorization: `Bearer ${loginData.token}` },
    });
    assert.equal(overviewRes.status, 200);
    const overviewData = (await overviewRes.json()) as { metrics: { issuesRepaired: number; errorsDetected: number } };
    assert.equal(overviewData.metrics.issuesRepaired, 0);
    assert.ok(overviewData.metrics.errorsDetected >= 1);

    // 7b. Verify project source file tree & read endpoint enforces path safety
    const filesListRes = await fetch(`${baseUrl}/projects/${uploadData.project.id}/files`, {
      headers: { Authorization: `Bearer ${loginData.token}` },
    });
    assert.equal(filesListRes.status, 200);
    const filesListData = (await filesListRes.json()) as { files: string[] };
    assert.ok(filesListData.files.includes('app.py'));

    const fileReadRes = await fetch(
      `${baseUrl}/projects/${uploadData.project.id}/files?path=${encodeURIComponent('app.py')}`,
      { headers: { Authorization: `Bearer ${loginData.token}` } }
    );
    assert.equal(fileReadRes.status, 200);
    const fileReadData = (await fileReadRes.json()) as { activePath: string; content: string };
    assert.equal(fileReadData.activePath, 'app.py');
    assert.ok(fileReadData.content.includes('def add('));

    const traversalRes = await fetch(
      `${baseUrl}/projects/${uploadData.project.id}/files?path=${encodeURIComponent('../../etc/passwd')}`,
      { headers: { Authorization: `Bearer ${loginData.token}` } }
    );
    assert.equal(traversalRes.status, 400);

    // 7c. Verify notifications read-all works cleanly
    const readAllRes = await fetch(`${baseUrl}/notifications/read-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${loginData.token}` },
    });
    assert.equal(readAllRes.status, 200);

    // 8. Delete project cleanly
    const delRes = await fetch(`${baseUrl}/projects/${uploadData.project.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${loginData.token}` },
    });
    assert.equal(delRes.status, 200);
  } finally {
    server.close();
  }
});

test('GitHub App RS256 JWT, credential encryption, and OAuth state nonce binding', async () => {
  const crypto = await import('node:crypto');
  const { encryptSecret, decryptSecret, redactSecrets } = await import('../security/guardrails.ts');
  const { signGitHubAppJwt, verifyGitHubWebhookSignature } = await import('../github/githubClient.ts');
  const { createGitHubOAuthState, consumeGitHubOAuthState } = await import('../oauthHelpers.ts');

  // 1. AES-256-GCM encryption roundtrip + redaction of gho_ & private keys
  const rawToken = 'gho_exampleSuperSecretUserToken1234567890';
  const encrypted = encryptSecret(rawToken);
  assert.ok(!encrypted.includes(rawToken));
  assert.equal(decryptSecret(encrypted), rawToken);
  assert.ok(!redactSecrets(`Authorization: Bearer ${rawToken}`).includes(rawToken));

  // 2. GitHub App RS256 JWT signing + verification
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const jwt = signGitHubAppJwt('998877', privateKey);
  const [headerB64, payloadB64, sigB64] = jwt.split('.');
  assert.ok(headerB64 && payloadB64 && sigB64);
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
    iss: string;
    iat: number;
    exp: number;
  };
  assert.equal(payload.iss, '998877');
  assert.ok(payload.exp > payload.iat);
  const verified = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
    publicKey,
    Buffer.from(sigB64, 'base64url')
  );
  assert.equal(verified, true);

  // 3. OAuth state + cookie nonce binding (single-use + mismatch rejection)
  const { db } = await import('../db/database.ts');
  const existingUser = db.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get() as { id: number };
  const { state, nonce } = createGitHubOAuthState(existingUser.id, 'oauth');
  assert.equal(consumeGitHubOAuthState(state, 'wrong-nonce'), null);
  const { state: s2, nonce: n2 } = createGitHubOAuthState(existingUser.id, 'install');
  const entry = consumeGitHubOAuthState(s2, n2);
  assert.ok(entry);
  assert.equal(entry.userId, existingUser.id);
  assert.equal(entry.mode, 'install');
  assert.equal(consumeGitHubOAuthState(s2, n2), null); // replay blocked

  // 4. Webhook HMAC signature check
  const sampleBody = Buffer.from('{"action":"opened"}', 'utf8');
  const validSig = 'sha256=' + crypto.createHmac('sha256', 'whsec_test').update(sampleBody).digest('hex');
  assert.equal(verifyGitHubWebhookSignature(sampleBody, validSig, 'whsec_test'), true);
  assert.equal(verifyGitHubWebhookSignature(sampleBody, 'sha256=' + '0'.repeat(64), 'whsec_test'), false);
});

test('Multi-tenant isolation, RBAC, webhook delivery idempotency, and GitHub disconnect', async () => {
  const crypto = await import('node:crypto');
  const { db } = await import('../db/database.ts');
  const { encryptSecret } = await import('../security/guardrails.ts');

  process.env.GITHUB_WEBHOOK_SECRET = 'deploymind_webhook_test_secret';

  const { server } = await createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    // 1. Ensure an admin user & second engineer user exist
    const u1Res = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'tenant1@deploymind.test',
        name: 'Tenant One',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(u1Res.status, 201);
    const u1 = (await u1Res.json()) as { token: string; user: { id: number; role: string } };

    const u2Res = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'tenant2@deploymind.test',
        name: 'Tenant Two',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(u2Res.status, 201);
    const u2 = (await u2Res.json()) as { token: string; user: { id: number; role: string } };
    assert.equal(u2.user.role, 'engineer');

    // 2. RBAC enforcement on /api/admin/stats
    const rbacDenied = await fetch(`${baseUrl}/admin/stats`, {
      headers: { Authorization: `Bearer ${u2.token}` },
    });
    assert.equal(rbacDenied.status, 403);

    // 3. Seed encrypted GitHub connection + installation + repository for Tenant 1
    const rawUserToken = 'gho_tenant1SecretTokenValue987654321';
    db.prepare(
      `INSERT INTO github_connections (user_id, github_user_id, github_username, token_encrypted, scopes, avatar_url, auth_mode)
       VALUES (?, 55501, 'tenant1-gh', ?, 'repo', 'https://avatars.githubusercontent.com/u/55501', 'github_app')`
    ).run(u1.user.id, encryptSecret(rawUserToken));

    const instRes = db
      .prepare(
        `INSERT INTO github_installations (user_id, installation_id, account_login, account_type, repository_selection, status)
         VALUES (?, 77123, 'tenant1-gh', 'User', 'selected', 'active')`
      )
      .run(u1.user.id);

    // Also link a project so webhook failure recording populates detected_issues
    const projRes = db
      .prepare(
        `INSERT INTO projects (user_id, name, description, source_type, workspace_path, default_branch, status)
         VALUES (?, 'tenant1-gh/api-service', 'Tenant 1 Repo', 'github', '/tmp/t1-api', 'main', 'analyzed')`
      )
      .run(u1.user.id);
    const t1ProjectId = Number(projRes.lastInsertRowid);

    const repoInsert = db
      .prepare(
        `INSERT INTO github_repositories
          (user_id, installation_row_id, installation_id, github_repo_id, full_name, name, owner_login, private, default_branch, html_url, linked_project_id)
         VALUES (?, ?, 77123, 888999, 'tenant1-gh/api-service', 'api-service', 'tenant1-gh', 1, 'main', 'https://github.com/tenant1-gh/api-service', ?)`
      )
      .run(u1.user.id, Number(instRes.lastInsertRowid), t1ProjectId);
    const t1RepoRowId = Number(repoInsert.lastInsertRowid);

    // 4. Verify /api/github/connections never returns token_encrypted or plaintext token
    const connResp = await fetch(`${baseUrl}/github/connections`, {
      headers: { Authorization: `Bearer ${u1.token}` },
    });
    assert.equal(connResp.status, 200);
    const connText = await connResp.text();
    assert.ok(!connText.includes('token_encrypted'));
    assert.ok(!connText.includes(rawUserToken));
    const connJson = JSON.parse(connText) as { connected: boolean; authorizedRepoCount: number };
    assert.equal(connJson.connected, true);
    assert.equal(connJson.authorizedRepoCount, 1);

    // 5. Cross-tenant isolation: Tenant 2 cannot see or inspect Tenant 1's repos or project
    const u2Repos = await fetch(`${baseUrl}/github/repositories`, {
      headers: { Authorization: `Bearer ${u2.token}` },
    });
    assert.equal(u2Repos.status, 200);
    const u2ReposJson = (await u2Repos.json()) as { repositories: unknown[] };
    assert.equal(u2ReposJson.repositories.length, 0);

    const u2InspectT1 = await fetch(`${baseUrl}/github/repositories/${t1RepoRowId}/branches`, {
      headers: { Authorization: `Bearer ${u2.token}` },
    });
    assert.equal(u2InspectT1.status, 404);

    const u2DeleteT1Proj = await fetch(`${baseUrl}/projects/${t1ProjectId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${u2.token}` },
    });
    assert.equal(u2DeleteT1Proj.status, 404);

    // 6. Webhook signature enforcement & workflow_run failure automation & duplicate idempotency
    const webhookPayload = JSON.stringify({
      action: 'completed',
      repository: { id: 888999, full_name: 'tenant1-gh/api-service', default_branch: 'main' },
      workflow_run: {
        id: 444555,
        name: 'CI Build & Test',
        conclusion: 'failure',
        head_branch: 'main',
        head_sha: 'abc1234deadbeef',
      },
    });
    const badSigRes = await fetch(`${baseUrl}/github/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'workflow_run',
        'X-GitHub-Delivery': 'delivery-001',
        'X-Hub-Signature-256': 'sha256=' + 'a'.repeat(64),
      },
      body: webhookPayload,
    });
    assert.equal(badSigRes.status, 401);

    const validWebhookSig =
      'sha256=' + crypto.createHmac('sha256', 'deploymind_webhook_test_secret').update(webhookPayload).digest('hex');
    const goodHookRes = await fetch(`${baseUrl}/github/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'workflow_run',
        'X-GitHub-Delivery': 'delivery-001',
        'X-Hub-Signature-256': validWebhookSig,
      },
      body: webhookPayload,
    });
    assert.equal(goodHookRes.status, 200);
    const goodHookJson = (await goodHookRes.json()) as { received: boolean; duplicate?: boolean };
    assert.equal(goodHookJson.received, true);
    assert.ok(!goodHookJson.duplicate);

    // Duplicate delivery replay is ignored cleanly
    const dupHookRes = await fetch(`${baseUrl}/github/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'workflow_run',
        'X-GitHub-Delivery': 'delivery-001',
        'X-Hub-Signature-256': validWebhookSig,
      },
      body: webhookPayload,
    });
    assert.equal(dupHookRes.status, 200);
    const dupHookJson = (await dupHookRes.json()) as { duplicate: boolean };
    assert.equal(dupHookJson.duplicate, true);

    // Tenant 1 received the CI failure issue; Tenant 2 received nothing
    const u1Issues = await fetch(`${baseUrl}/issues`, { headers: { Authorization: `Bearer ${u1.token}` } });
    const u1IssuesJson = (await u1Issues.json()) as { issues: Array<{ title: string }> };
    assert.ok(u1IssuesJson.issues.some((i) => i.title.includes('CI Build & Test')));

    const u2Issues = await fetch(`${baseUrl}/issues`, { headers: { Authorization: `Bearer ${u2.token}` } });
    const u2IssuesJson = (await u2Issues.json()) as { issues: unknown[] };
    assert.equal(u2IssuesJson.issues.length, 0);

    // 6b. Hardening checks: email format, audit log tenant scoping, monitoring projectId ownership, LLM URL scheme, security headers
    const badEmailRes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', name: 'Bad', password: 'StrongPassword123!' }),
    });
    assert.equal(badEmailRes.status, 400);

    const u2AuditRes = await fetch(`${baseUrl}/security/audit-logs`, {
      headers: { Authorization: `Bearer ${u2.token}` },
    });
    assert.equal(u2AuditRes.status, 200);
    assert.equal(u2AuditRes.headers.get('x-content-type-options'), 'nosniff');
    const u2AuditJson = (await u2AuditRes.json()) as {
      logs: Array<{ action: string; resource_id: string | null }>;
    };
    assert.ok(!u2AuditJson.logs.some((l) => l.action === 'github.webhook.workflow_run'));

    const u2MonitorForeignProj = await fetch(`${baseUrl}/monitoring`, {
      method: 'POST',
      headers: { ...{ Authorization: `Bearer ${u2.token}` }, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Hijack Probe',
        url: 'https://example.com/health',
        projectId: t1ProjectId,
      }),
    });
    assert.equal(u2MonitorForeignProj.status, 404);

    const badLlmRes = await fetch(`${baseUrl}/settings/llm`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${u2.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ollamaBaseUrl: 'javascript:alert(1)', ollamaModel: 'qwen2.5-coder:7b' }),
    });
    assert.equal(badLlmRes.status, 400);

    // 7. Disconnect cleans up Tenant 1's GitHub connection, installations, and repositories
    const discRes = await fetch(`${baseUrl}/github/disconnect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u1.token}` },
    });
    assert.equal(discRes.status, 200);

    const postDiscConn = await fetch(`${baseUrl}/github/connections`, {
      headers: { Authorization: `Bearer ${u1.token}` },
    });
    const postDiscJson = (await postDiscConn.json()) as { connected: boolean; authorizedRepoCount: number };
    assert.equal(postDiscJson.connected, false);
    assert.equal(postDiscJson.authorizedRepoCount, 0);
  } finally {
    server.close();
  }
});

test('All-in-One 14-Agent Platform: registry, code review, log debugger, test generation/execution, architecture, release risk, incidents, docs & RBAC', async () => {
  const { server } = await createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    // 1. Register Owner + Collaborator + Outsider
    const ownerReg = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'platform-owner@deploymind.test',
        name: 'Platform Owner',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(ownerReg.status, 201);
    const owner = (await ownerReg.json()) as { token: string; user: { id: number } };

    const collabReg = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'platform-collab@deploymind.test',
        name: 'Team Collaborator',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(collabReg.status, 201);
    const collab = (await collabReg.json()) as { token: string; user: { id: number } };

    const outsiderReg = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'platform-outsider@deploymind.test',
        name: 'Outsider User',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(outsiderReg.status, 201);
    const outsider = (await outsiderReg.json()) as { token: string; user: { id: number } };

    const ownerHeaders = { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' };
    const collabHeaders = { Authorization: `Bearer ${collab.token}`, 'Content-Type': 'application/json' };

    // 2. Unauthenticated request blocked cleanly
    const unauthRes = await fetch(`${baseUrl}/agents/registry`);
    assert.equal(unauthRes.status, 401);

    // 3. 14-Agent Registry Verification
    const regRes = await fetch(`${baseUrl}/agents/registry`, { headers: ownerHeaders });
    assert.equal(regRes.status, 200);
    const regJson = (await regRes.json()) as {
      agents: Array<{ id: string; responsibility: string; executionBoundary: string }>;
      stats: { registeredAgents: number };
    };
    assert.equal(regJson.stats.registeredAgents, 14);
    assert.equal(regJson.agents.length, 14);
    assert.ok(regJson.agents.some((a) => a.id === 'architecture-intelligence'));
    assert.ok(regJson.agents.some((a) => a.id === 'release-risk-intelligence'));
    assert.ok(regJson.agents.some((a) => a.id === 'team-collaboration'));

    // 4. Create Python + Express-style multi-file project workspace
    const createProjRes = await fetch(`${baseUrl}/projects`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        name: 'Intelligence Showcase Service',
        description: 'Multi-module service for 14-agent verification',
        files: [
          {
            path: 'app.py',
            content: [
              'import subprocess',
              'from fastapi import FastAPI',
              '',
              'app = FastAPI()',
              '',
              'def compute_total(a: int, b: int) -> int:',
              '    return a + b',
              '',
              '@app.get("/healthz")',
              'def healthz():',
              '    return {"ok": True}',
              '',
              'def run_diag(arg: str) -> str:',
              '    res = subprocess.run(["echo", arg], capture_output=True, text=True, shell=True)',
              '    return res.stdout',
            ].join('\n'),
          },
          {
            path: 'requirements.txt',
            content: 'fastapi\npyyaml==5.3.1\n',
          },
          {
            path: 'src/routes.js',
            content: [
              'const fs = require("fs");',
              'function parseBody(raw) {',
              '  if (raw == "") return null;',
              '  return JSON.parse(raw);',
              '}',
              'module.exports = { parseBody };',
            ].join('\n'),
          },
          {
            path: 'Dockerfile',
            content: 'FROM node:22-alpine\nCMD ["node", "src/routes.js"]',
          },
        ],
      }),
    });
    assert.equal(createProjRes.status, 201);
    const createdProj = (await createProjRes.json()) as {
      project: { id: number };
      issues: Array<{ id: number; title: string; finding_certainty?: string }>;
      task: { id: number };
    };
    const projectId = createdProj.project.id;

    // 5. Verify Central Orchestrator populated 8-step plan_json & report_json + downstream artifacts
    const projDetailRes = await fetch(`${baseUrl}/projects/${projectId}`, { headers: ownerHeaders });
    assert.equal(projDetailRes.status, 200);
    const projDetail = (await projDetailRes.json()) as {
      tasks: Array<{ plan_json?: string; report_json?: string }>;
      issues: Array<{ id: number; finding_certainty?: string }>;
    };
    assert.ok(projDetail.tasks.length >= 1);
    const plan = JSON.parse(projDetail.tasks[0].plan_json || '[]') as Array<{ step: number; agent: string }>;
    const report = JSON.parse(projDetail.tasks[0].report_json || '{}') as {
      issuesDetected: number;
      codeReviewFindings: number;
      apiEndpointsExtracted: number;
      releaseRiskScore: number | null;
    };
    assert.equal(plan.length, 8);
    assert.ok(report.issuesDetected >= 1);
    assert.ok(report.codeReviewFindings >= 1);
    assert.ok(report.apiEndpointsExtracted >= 1);
    assert.ok(typeof report.releaseRiskScore === 'number');

    // 6. Code Review Agent persisted & status updatable
    const reviewsRes = await fetch(`${baseUrl}/code-reviews?projectId=${projectId}`, { headers: ownerHeaders });
    assert.equal(reviewsRes.status, 200);
    const reviewsJson = (await reviewsRes.json()) as {
      reviews: Array<{ id: number; rule_id: string; status: string }>;
    };
    assert.ok(reviewsJson.reviews.length >= 1);
    const patchReviewRes = await fetch(`${baseUrl}/code-reviews/${reviewsJson.reviews[0].id}`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ status: 'acknowledged' }),
    });
    assert.equal(patchReviewRes.status, 200);

    // 7. Stack Trace & Log Debugger correlates exact workspace file & line
    const debugRes = await fetch(`${baseUrl}/projects/${projectId}/debug-logs`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        logs: 'Traceback (most recent call last):\n  File "app.py", line 14, in run_diag\n    subprocess.CalledProcessError: failed',
      }),
    });
    assert.equal(debugRes.status, 200);
    const debugJson = (await debugRes.json()) as {
      diagnosis: {
        matchedFiles: Array<{ filePath: string; lineNumber: number | null }>;
        certainty: string;
      };
    };
    assert.ok(debugJson.diagnosis.matchedFiles.some((m) => m.filePath === 'app.py' && m.lineNumber === 14));
    assert.equal(debugJson.diagnosis.certainty, 'confirmed');

    // 8. AI Test Generation separates 'generated' from sandbox execution ('passed')
    const genTestsRes = await fetch(`${baseUrl}/projects/${projectId}/tests/generate`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(genTestsRes.status, 201);
    const genTestsJson = (await genTestsRes.json()) as {
      tests: Array<{ id: number; status: string; test_framework: string }>;
    };
    assert.ok(genTestsJson.tests.length >= 1);
    const generatedOne = genTestsJson.tests.find((t) => t.status === 'generated');
    assert.ok(generatedOne, 'Newly generated test must start in generated status before execution');

    const runTestRes = await fetch(`${baseUrl}/tests/${generatedOne.id}/run`, {
      method: 'POST',
      headers: ownerHeaders,
    });
    assert.equal(runTestRes.status, 200);
    const runTestJson = (await runTestRes.json()) as {
      test: { status: string };
      execution: { passed: boolean; executed: boolean };
    };
    assert.equal(runTestJson.execution.executed, false);
    assert.equal(runTestJson.execution.passed, false);
    assert.equal(runTestJson.test.status, 'generated');

    // 9. Dependency Intelligence + Architecture Intelligence + Deployment Log Analyzer + Release Risk
    const depsRes = await fetch(`${baseUrl}/dependencies?projectId=${projectId}`, { headers: ownerHeaders });
    assert.equal(depsRes.status, 200);
    const depsJson = (await depsRes.json()) as { dependencies: Array<{ package_name: string; risk_level: string }> };
    assert.ok(depsJson.dependencies.some((d) => d.package_name === 'pyyaml'));

    const archRes = await fetch(`${baseUrl}/projects/${projectId}/architecture`, { headers: ownerHeaders });
    assert.equal(archRes.status, 200);
    const archJson = (await archRes.json()) as {
      report: { mermaid_diagram: string; api_endpoints_json: string };
    };
    assert.ok(archJson.report.mermaid_diagram.includes('graph LR'));
    assert.ok(archJson.report.api_endpoints_json.includes('/healthz'));

    const deployLogRes = await fetch(`${baseUrl}/projects/${projectId}/deployment/analyze-logs`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ logs: 'Error: listen EADDRINUSE: address already in use :::3000\nExit code 137 (OOM)' }),
    });
    assert.equal(deployLogRes.status, 200);
    const deployLogJson = (await deployLogRes.json()) as { detectedIssues: Array<{ pattern: string }> };
    assert.ok(deployLogJson.detectedIssues.length >= 1);

    const riskRes = await fetch(`${baseUrl}/projects/${projectId}/release-risk/assess`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ releaseRef: 'v1.2.0-rc1' }),
    });
    assert.equal(riskRes.status, 201);
    const riskJson = (await riskRes.json()) as {
      assessment: { risk_score: number; risk_level: string; factors_json: string };
    };
    assert.ok(riskJson.assessment.risk_score >= 0 && riskJson.assessment.risk_score <= 100);
    const factors = JSON.parse(riskJson.assessment.factors_json) as Array<{ evidence: string }>;
    assert.ok(factors.length >= 1);

    // 10. Incident Investigation & Lifecycle
    const incRes = await fetch(`${baseUrl}/incidents/investigate`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        projectId,
        title: 'Production worker OOM',
        logExcerpt: 'Container killed with Exit 137 OOM during peak traffic',
      }),
    });
    assert.equal(incRes.status, 201);
    const incJson = (await incRes.json()) as { incident: { id: number; severity: string; status: string } };
    assert.equal(incJson.incident.severity, 'Critical');
    assert.equal(incJson.incident.status, 'open');

    const resolveIncRes = await fetch(`${baseUrl}/incidents/${incJson.incident.id}`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({ status: 'resolved' }),
    });
    assert.equal(resolveIncRes.status, 200);
    const resolvedInc = (await resolveIncRes.json()) as { incident: { status: string; resolved_at: string | null } };
    assert.equal(resolvedInc.incident.status, 'resolved');
    assert.ok(resolvedInc.incident.resolved_at);

    // 11. Engineering Documentation Center
    const docRes = await fetch(`${baseUrl}/projects/${projectId}/docs/generate`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ docType: 'api' }),
    });
    assert.equal(docRes.status, 201);
    const docJson = (await docRes.json()) as { doc: { doc_type: string; content_markdown: string } };
    assert.equal(docJson.doc.doc_type, 'api');
    assert.ok(docJson.doc.content_markdown.includes('/healthz'));

    // 12. Team Collaboration & Multi-Tenant RBAC Enforcement
    // Stage a repair first to test approve RBAC boundary
    const repairStageRes = await fetch(`${baseUrl}/issues/${projDetail.issues[0].id}/repair`, {
      method: 'POST',
      headers: ownerHeaders,
    });
    assert.equal(repairStageRes.status, 201);
    const repairStaged = (await repairStageRes.json()) as { repair: { id: number } };

    // Outsider receives 404 (cannot enumerate project ID)
    const outsiderRead = await fetch(`${baseUrl}/projects/${projectId}`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(outsiderRead.status, 404);

    // Collaborator also receives 404 before any grant
    const preGrantRead = await fetch(`${baseUrl}/projects/${projectId}`, { headers: collabHeaders });
    assert.equal(preGrantRead.status, 404);

    // Owner creates an organization, adds collaborator, and grants 'read' on the project
    const orgRes = await fetch(`${baseUrl}/team/organizations`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ name: 'Platform Core Team' }),
    });
    assert.equal(orgRes.status, 201);
    const orgJson = (await orgRes.json()) as { organization: { id: number } };

    const addMemRes = await fetch(`${baseUrl}/team/organizations/${orgJson.organization.id}/members`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ email: 'platform-collab@deploymind.test', role: 'viewer' }),
    });
    assert.equal(addMemRes.status, 201);

    const assignOrgRes = await fetch(`${baseUrl}/team/projects/${projectId}/organization`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ organizationId: orgJson.organization.id }),
    });
    assert.equal(assignOrgRes.status, 200);

    // Viewer via org membership can read project (200) but cannot mutate (403) or approve repairs (403)
    const viewerRead = await fetch(`${baseUrl}/projects/${projectId}`, { headers: collabHeaders });
    assert.equal(viewerRead.status, 200);
    const viewerAnalyze = await fetch(`${baseUrl}/projects/${projectId}/code-review`, {
      method: 'POST',
      headers: collabHeaders,
    });
    assert.equal(viewerAnalyze.status, 403);
    const viewerApprove = await fetch(`${baseUrl}/repairs/${repairStaged.repair.id}/approve`, {
      method: 'POST',
      headers: collabHeaders,
    });
    assert.equal(viewerApprove.status, 403);

    // Grant collaborator explicit 'write' permission -> can run code-review (200), still blocked on approve (403)
    const grantWriteRes = await fetch(`${baseUrl}/team/projects/${projectId}/permissions`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ email: 'platform-collab@deploymind.test', permission: 'write' }),
    });
    assert.equal(grantWriteRes.status, 201);
    const writerReview = await fetch(`${baseUrl}/projects/${projectId}/code-review`, {
      method: 'POST',
      headers: collabHeaders,
    });
    assert.equal(writerReview.status, 200);
    const writerApprove = await fetch(`${baseUrl}/repairs/${repairStaged.repair.id}/approve`, {
      method: 'POST',
      headers: collabHeaders,
    });
    assert.equal(writerApprove.status, 403);

    // Grant collaborator 'approve' -> can reject repair (200), still blocked on admin DELETE (403)
    const grantApproveRes = await fetch(`${baseUrl}/team/projects/${projectId}/permissions`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ email: 'platform-collab@deploymind.test', permission: 'approve' }),
    });
    assert.equal(grantApproveRes.status, 201);
    const approverReject = await fetch(`${baseUrl}/repairs/${repairStaged.repair.id}/reject`, {
      method: 'POST',
      headers: collabHeaders,
    });
    assert.equal(approverReject.status, 200);
    const approverDelete = await fetch(`${baseUrl}/projects/${projectId}`, {
      method: 'DELETE',
      headers: collabHeaders,
    });
    assert.equal(approverDelete.status, 403);

    // Owner cleans up project
    const ownerDelete = await fetch(`${baseUrl}/projects/${projectId}`, {
      method: 'DELETE',
      headers: ownerHeaders,
    });
    assert.equal(ownerDelete.status, 200);
  } finally {
    server.close();
  }
});

test('Audit regression suite: validation, JSON 404, SSRF, path traversal, expired sessions, rate limits, rollback, and cascade delete', async () => {
  const { execFileSync } = await import('node:child_process');
  const { db } = await import('../db/database.ts');
  const { hashToken } = await import('../security/auth.ts');
  const { server } = await createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    // 1. Malformed auth inputs return 400 cleanly (never 500 TypeError)
    const badReg = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'badreg@deploymind.test', name: 'Bad', password: { invalid: true } }),
    });
    assert.equal(badReg.status, 400);

    const badLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 12345, password: ['bad'] }),
    });
    assert.equal(badLogin.status, 400);

    // 2. Unmatched /api/* route returns JSON 404 (not Express HTML)
    const unknownApi = await fetch(`${baseUrl}/nonexistent/endpoint`);
    assert.equal(unknownApi.status, 404);
    assert.ok((unknownApi.headers.get('content-type') || '').includes('application/json'));
    const unknownJson = (await unknownApi.json()) as { error: string };
    assert.equal(unknownJson.error, 'API endpoint not found');

    // Register primary test user
    const reg = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'audit-regression@deploymind.test',
        name: 'Audit Tester',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(reg.status, 201);
    const userJson = (await reg.json()) as { token: string; user: { id: number } };
    const headers = {
      Authorization: `Bearer ${userJson.token}`,
      'Content-Type': 'application/json',
    };

    // 3. Expired session returns 401 and removes expired row
    const expiredRaw = 'expired_token_value_' + 'a'.repeat(32);
    db.prepare('INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(
      userJson.user.id,
      hashToken(expiredRaw),
      new Date(Date.now() - 60_000).toISOString()
    );
    const expiredRes = await fetch(`${baseUrl}/projects`, {
      headers: { Authorization: `Bearer ${expiredRaw}` },
    });
    assert.equal(expiredRes.status, 401);

    // 4. SSRF protection on PUT /settings/llm
    const ssrfMetadata = await fetch(`${baseUrl}/settings/llm`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        provider: 'ollama',
        ollamaBaseUrl: 'http://169.254.169.254/latest/meta-data/',
        ollamaModel: 'qwen2.5-coder:7b',
        geminiModel: 'gemini-2.5-flash',
      }),
    });
    assert.equal(ssrfMetadata.status, 400);

    const ssrfGoogleMeta = await fetch(`${baseUrl}/settings/llm`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        provider: 'ollama',
        ollamaBaseUrl: 'http://metadata.google.internal/computeMetadata/v1/',
        ollamaModel: 'qwen2.5-coder:7b',
        geminiModel: 'gemini-2.5-flash',
      }),
    });
    assert.equal(ssrfGoogleMeta.status, 400);

    const validOllama = await fetch(`${baseUrl}/settings/llm`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        provider: 'ollama',
        ollamaBaseUrl: 'http://localhost:11434',
        ollamaModel: 'qwen2.5-coder:7b',
        geminiModel: 'gemini-2.5-flash',
      }),
    });
    assert.equal(validOllama.status, 200);

    // 5. Invalid IDs return 400 and missing IDs return 404 across routes
    const badNotif = await fetch(`${baseUrl}/notifications/abc/read`, { method: 'POST', headers });
    assert.equal(badNotif.status, 400);
    const missingNotif = await fetch(`${baseUrl}/notifications/999999/read`, { method: 'POST', headers });
    assert.equal(missingNotif.status, 404);

    const badMonitor = await fetch(`${baseUrl}/monitoring/abc`, { method: 'DELETE', headers });
    assert.equal(badMonitor.status, 400);
    const missingMonitor = await fetch(`${baseUrl}/monitoring/999999`, { method: 'DELETE', headers });
    assert.equal(missingMonitor.status, 404);

    const badReviewQuery = await fetch(`${baseUrl}/code-reviews?projectId=abc`, { headers });
    assert.equal(badReviewQuery.status, 400);
    const badTestsQuery = await fetch(`${baseUrl}/tests?projectId=abc`, { headers });
    assert.equal(badTestsQuery.status, 400);
    const badReviewPatch = await fetch(`${baseUrl}/code-reviews/abc`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'resolved' }),
    });
    assert.equal(badReviewPatch.status, 400);
    const badIncident = await fetch(`${baseUrl}/incidents/investigate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: 'abc', title: 'Bad' }),
    });
    assert.equal(badIncident.status, 400);
    const badOrgMember = await fetch(`${baseUrl}/team/organizations/abc/members`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email: 'x@y.com', role: 'viewer' }),
    });
    assert.equal(badOrgMember.status, 400);

    // 6. Upload a small project to test path traversal, concurrent analyze, rollback & cascade delete
    const zip = new AdmZip();
    zip.addFile(
      'app.py',
      Buffer.from(
        'import subprocess\nfrom flask import Flask\napp = Flask(__name__)\n@app.route("/health")\ndef health():\n    subprocess.run(["echo", "ok"], shell=True)\n    return "ok"\n',
        'utf-8'
      )
    );
    const form = new FormData();
    form.append('name', 'Regression Service');
    form.append('archive', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'reg.zip');

    const upRes = await fetch(`${baseUrl}/projects/upload-zip`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userJson.token}` },
      body: form,
    });
    assert.equal(upRes.status, 201);
    const upJson = (await upRes.json()) as {
      project: { id: number; workspace_path: string; default_branch: string };
    };
    const projectId = upJson.project.id;
    const workspacePath = upJson.project.workspace_path;

    // 6a. Path traversal & nonexistent file on tests/generate -> 400
    const travRes = await fetch(`${baseUrl}/projects/${projectId}/tests/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ targetFile: '../../etc/passwd' }),
    });
    assert.equal(travRes.status, 400);

    const missingTargetRes = await fetch(`${baseUrl}/projects/${projectId}/tests/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ targetFile: 'does_not_exist.py' }),
    });
    assert.equal(missingTargetRes.status, 400);

    // 6b. Concurrent /analyze calls complete cleanly without race errors
    const [a1, a2] = await Promise.all([
      fetch(`${baseUrl}/projects/${projectId}/analyze`, { method: 'POST', headers }),
      fetch(`${baseUrl}/projects/${projectId}/analyze`, { method: 'POST', headers }),
    ]);
    assert.equal(a1.status, 200);
    assert.equal(a2.status, 200);
    const t1 = ((await a1.json()) as { taskId: number }).taskId;
    const t2 = ((await a2.json()) as { taskId: number }).taskId;
    assert.ok(t1 > 0 && t2 > 0);

    // Wait for analysis task completion
    for (let i = 0; i < 60; i++) {
      const tr = await fetch(`${baseUrl}/agent/tasks/${t1}`, { headers });
      const tj = (await tr.json()) as { task: { status: string } };
      if (tj.task.status === 'completed' || tj.task.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 150));
    }

    // 6c. Failed repair verification rollback leaves base branch checked out & clean working tree
    const projBefore = await fetch(`${baseUrl}/projects/${projectId}`, { headers });
    const projData = (await projBefore.json()) as {
      project: { default_branch: string };
      issues: Array<{ id: number }>;
    };
    assert.ok(projData.issues.length > 0);
    const issueId = projData.issues[0].id;

    const brokenPatchBranch = 'deploymind/test-rollback';
    const origApp = fs.readFileSync(path.join(workspacePath, 'app.py'), 'utf-8');
    const badRepairId = Number(
      db
        .prepare(
          `INSERT INTO repair_suggestions (project_id, issue_id, branch_name, summary, explanation, confidence, confidence_reason, status)
           VALUES (?, ?, ?, 'Broken syntax patch', 'Intentional syntax break for rollback test', 10, 'Test', 'pending')`
        )
        .run(projectId, issueId, brokenPatchBranch).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO repair_files (repair_id, file_path, original_content, proposed_content, diff_text, change_reason)
       VALUES (?, 'app.py', ?, ?, '', 'Intentional syntax break')`
    ).run(badRepairId, origApp, 'def broken_syntax(:\n    pass\n');
   

    const failApprove = await fetch(`${baseUrl}/repairs/${badRepairId}/approve`, { method: 'POST', headers });
    assert.equal(failApprove.status, 200);
    const failJson = (await failApprove.json()) as { allPassed: boolean };
    assert.equal(failJson.allPassed, false);

    // File must be restored & git HEAD must be back on default branch with clean status
assert.equal(
  fs.readFileSync(path.join(workspacePath, 'app.py'), 'utf-8').replace(/\r\n/g, '\n'),
  origApp.replace(/\r\n/g, '\n')
);
    const currentBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: workspacePath,
      encoding: 'utf-8',
    }).trim();
    assert.equal(currentBranch, projData.project.default_branch);
    const gitStatus = execFileSync('git', ['status', '--porcelain'], {
      cwd: workspacePath,
      encoding: 'utf-8',
    }).trim();
    assert.equal(gitStatus, '');

    // 6d. Cascading delete removes DB children and workspace directory
    const delRes = await fetch(`${baseUrl}/projects/${projectId}`, { method: 'DELETE', headers });
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(workspacePath), false);
    const orphanIssues = (
      db.prepare('SELECT COUNT(*) AS cnt FROM detected_issues WHERE project_id = ?').get(projectId) as { cnt: number }
    ).cnt;
    assert.equal(orphanIssues, 0);

    // 7. Auth login rate limiting triggers 429 after repeated failures
    let saw429 = false;
    for (let i = 0; i < 20; i++) {
      const attempt = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'rate-limit-probe@deploymind.test', password: 'WrongPassword123!' }),
      });
      if (attempt.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true);
  } finally {
    server.close();
  }
});

test('Pre-production hardening: Cache-Control, float ID rejection, session pruning, encryption status, and WS tenant isolation', async () => {
  const { WebSocket } = await import('ws');
  const { db } = await import('../db/database.ts');
  const { hashToken, pruneExpiredSessions } = await import('../security/auth.ts');
  const { isPersistentEncryptionConfigured } = await import('../security/guardrails.ts');
  const { server, wss } = await createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  const wsBase = `ws://127.0.0.1:${addr.port}/ws/agent`;

  const openSockets: InstanceType<typeof WebSocket>[] = [];
  const connectWs = (url: string) =>
    new Promise<{ ws: InstanceType<typeof WebSocket>; messages: Array<Record<string, unknown>> }>((resolve, reject) => {
      const ws = new WebSocket(url);
      openSockets.push(ws);
      const messages: Array<Record<string, unknown>> = [];
      let settled = false;
      ws.on('message', (raw) => {
        try {
          messages.push(JSON.parse(raw.toString()));
        } catch {
          // ignore
        }
      });
      ws.once('open', () => {
        settled = true;
        resolve({ ws, messages });
      });
      ws.once('unexpected-response', (_req, res) => {
        if (!settled) {
          settled = true;
          reject(new Error(`WS_HTTP_${res.statusCode}`));
        }
      });
      ws.once('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    });

  try {
    // 1. /api/health returns Cache-Control: no-store
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('cache-control'), 'no-store');

    // Register two separate tenant users
    const regA = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'ws-tenant-a@deploymind.test',
        name: 'Tenant A',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(regA.status, 201);
    const tenantA = (await regA.json()) as { token: string; user: { id: number } };

    const regB = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'ws-tenant-b@deploymind.test',
        name: 'Tenant B',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(regB.status, 201);
    const tenantB = (await regB.json()) as { token: string; user: { id: number } };

    const headersA = { Authorization: `Bearer ${tenantA.token}`, 'Content-Type': 'application/json' };

    // 2. Float project ID must return 400 (strict integer validation)
    const floatProjRes = await fetch(`${baseUrl}/projects/1.5`, { headers: headersA });
    assert.equal(floatProjRes.status, 400);

    // 3. pruneExpiredSessions cleans ISO8601 expired tokens and preserves valid tokens
    const staleTok = 'stale_prune_' + 'x'.repeat(24);
    const validTok = 'valid_prune_' + 'y'.repeat(24);
    db.prepare('INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(
      tenantA.user.id,
      hashToken(staleTok),
      new Date(Date.now() - 120_000).toISOString()
    );
    db.prepare('INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(
      tenantA.user.id,
      hashToken(validTok),
      new Date(Date.now() + 120_000).toISOString()
    );
    const prunedCount = pruneExpiredSessions();
    assert.ok(prunedCount >= 1);
    assert.equal(
      db.prepare('SELECT id FROM sessions WHERE token_hash = ?').get(hashToken(staleTok)),
      undefined
    );
    assert.ok(
      db.prepare('SELECT id FROM sessions WHERE token_hash = ?').get(hashToken(validTok))
    );

    // 4. Security audit endpoint reports persistentEncryptionConfigured & Cache-Control: no-store
    const auditRes = await fetch(`${baseUrl}/security/audit-logs`, { headers: headersA });
    assert.equal(auditRes.status, 200);
    assert.equal(auditRes.headers.get('cache-control'), 'no-store');
    const auditJson = (await auditRes.json()) as {
      guardrails: { persistentEncryptionConfigured: boolean };
    };
    assert.equal(auditJson.guardrails.persistentEncryptionConfigured, isPersistentEncryptionConfigured());

    // 5. WebSocket rejects unauthenticated upgrades (401)
    await assert.rejects(() => connectWs(`${wsBase}?token=invalid_token`), /WS_HTTP_401/);

    // Tenant A uploads an isolated project
    const zip = new AdmZip();
    zip.addFile('main.py', Buffer.from('def ok():\n    return 1\n', 'utf-8'));
    const form = new FormData();
    form.append('name', 'WS Tenant A Project');
    form.append('archive', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'ws.zip');
    const upRes = await fetch(`${baseUrl}/projects/upload-zip`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantA.token}` },
      body: form,
    });
    assert.equal(upRes.status, 201);
    const projectAId = ((await upRes.json()) as { project: { id: number } }).project.id;

    // Both Tenant A and Tenant B subscribe on wildcard stream /ws/agent
    const sockA = await connectWs(`${wsBase}?token=${encodeURIComponent(tenantA.token)}`);
    const sockB = await connectWs(`${wsBase}?token=${encodeURIComponent(tenantB.token)}`);

    // Tenant A starts analysis task
    const analyzeRes = await fetch(`${baseUrl}/projects/${projectAId}/analyze`, {
      method: 'POST',
      headers: headersA,
    });
    assert.equal(analyzeRes.status, 200);
    const taskAId = ((await analyzeRes.json()) as { taskId: number }).taskId;

    // Tenant B must be rejected when subscribing directly to Tenant A's task channel (403)
    await assert.rejects(
      () => connectWs(`${wsBase}/${taskAId}?token=${encodeURIComponent(tenantB.token)}`),
      /WS_HTTP_403/
    );

    // Invalid task path returns 400
    await assert.rejects(
      () => connectWs(`${wsBase}/not-a-number?token=${encodeURIComponent(tenantA.token)}`),
      /WS_HTTP_400/
    );

    // Wait for analysis completion
    for (let i = 0; i < 60; i++) {
      const tr = await fetch(`${baseUrl}/agent/tasks/${taskAId}`, { headers: headersA });
      const tj = (await tr.json()) as { task: { status: string } };
      if (tj.task.status === 'completed' || tj.task.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await new Promise((r) => setTimeout(r, 100));

    // Tenant A received live events for taskAId; Tenant B received ZERO events for taskAId
    const aTaskEvents = sockA.messages.filter((m) => m.taskId === taskAId);
    const bTaskEvents = sockB.messages.filter((m) => m.taskId === taskAId);
    assert.ok(aTaskEvents.length > 0, 'Tenant A should receive live WebSocket events for own project');
    assert.equal(bTaskEvents.length, 0, 'Tenant B must never receive Tenant A WebSocket events');

    // Clean up project A
    const delA = await fetch(`${baseUrl}/projects/${projectAId}`, { method: 'DELETE', headers: headersA });
    assert.equal(delA.status, 200);
  } finally {
    for (const s of openSockets) {
      try {
        s.terminate();
      } catch {
        // ignore
      }
    }
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }
    server.close();
  }
});

test('TypeScript diagnostics detect TS2307, TS2322, and undefined env vars without duplicates', async () => {
  const { analyzeProjectWorkspace } = await import('../analyzers/projectAnalyzer.ts');
  const { analyzeDeploymentLogs } = await import('../agents/architectureAndRisk.ts');

  const tsDir = path.join(tmpBase, 'ts-broken-test');
  fs.mkdirSync(path.join(tsDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(tsDir, 'package.json'),
    JSON.stringify({ name: 'deploymind-broken-test', version: '1.0.0', dependencies: {} }, null, 2)
  );
  fs.writeFileSync(
    path.join(tsDir, 'src', 'index.ts'),
    [
      "import dotenv from 'dotenv';",
      'dotenv.config();',
      'const port: number = "3000";',
      'const appName: string = process.env.APP_NAME;',
      'console.log(port, appName);',
    ].join('\n')
  );

  const report = await analyzeProjectWorkspace(tsDir);
  assert.ok(report.languages.includes('TypeScript'));

  const ts2307 = report.findings.filter((f) => f.ruleId === 'ts-compiler-2307');
  assert.equal(ts2307.length, 1);
  assert.equal(ts2307[0].filePath, 'src/index.ts');
  assert.equal(ts2307[0].lineNumber, 1);
  assert.equal(ts2307[0].category, 'dependency');
  assert.ok(ts2307[0].suggestedSolution.includes('dotenv'));

  const ts2322 = report.findings.filter((f) => f.ruleId === 'ts-compiler-2322');
  assert.equal(ts2322.length, 2);
  assert.ok(ts2322.some((f) => f.lineNumber === 3 && f.errorMessage.includes('number')));
  assert.ok(ts2322.some((f) => f.lineNumber === 4 && f.errorMessage.includes('undefined')));

  // No noisy TS2580 "Cannot find name 'process'" when @types/node is absent
  assert.equal(report.findings.filter((f) => f.ruleId === 'ts-compiler-2580').length, 0);

  // Deployment log analyzer must not false-positive on "report" / "support"
  const logAnalysis = analyzeDeploymentLogs('Build report generated. Contact support for export details.');
  assert.equal(logAnalysis.detectedIssues.length, 0);
});

test('GitHub archive download handles auth headers, HTTP 429 retry/backoff, size limits, and workspace preservation', async () => {
  const {
    ArchiveLimitError,
    GitHubApiError,
    downloadGitHubArchiveToWorkspace,
    validateBranchName,
    validateRepoFullName,
  } = await import('../github/githubClient.ts');

  assert.throws(() => validateRepoFullName('../evil/repo'));
  assert.throws(() => validateBranchName('--upload-pack=evil'));
  assert.equal(validateRepoFullName('JoshwaBaskar/deploymind-broken-test'), 'JoshwaBaskar/deploymind-broken-test');

  const validZip = new AdmZip();
  validZip.addFile('owner-repo-abc123/index.ts', Buffer.from('export const ok = true;\n'));
  const zipBytes = validZip.toBuffer();

  const existingDir = path.join(tmpBase, 'gh-preserve-ws');
  fs.mkdirSync(existingDir, { recursive: true });
  fs.writeFileSync(path.join(existingDir, 'keep.txt'), 'original-content');

  const origFetch = globalThis.fetch;
  try {
    // 1. Mock 429 with Retry-After: 0 followed by 200 ZIP success, asserting auth headers
    let calls = 0;
    let sawAuthHeader = false;
    let sawApiVersion = false;
    globalThis.fetch = (async (_url, init) => {
      calls++;
      const headers = new Headers(init?.headers);
      if (headers.get('authorization') === 'Bearer ghs_test_installation_token') sawAuthHeader = true;
      if (headers.get('x-github-api-version') === '2022-11-28') sawApiVersion = true;
      if (calls === 1) {
        return new Response('rate limit exceeded', {
          status: 429,
          headers: { 'Retry-After': '0' },
        });
      }
      return new Response(new Uint8Array(zipBytes), {
        status: 200,
        headers: { 'Content-Type': 'application/zip' },
      });
    }) as typeof fetch;

    const count = await downloadGitHubArchiveToWorkspace(
      'ghs_test_installation_token',
      'octocat/hello-world',
      'main',
      existingDir
    );
    assert.equal(count, 1);
    assert.equal(calls, 2);
    assert.equal(sawAuthHeader, true);
    assert.equal(sawApiVersion, true);
    assert.ok(fs.existsSync(path.join(existingDir, 'index.ts')));

    // 2. Mock long Retry-After 429 -> fails fast without endless retrying & preserves existing workspace
    fs.writeFileSync(path.join(existingDir, 'preserved.txt'), 'do-not-delete');
    let rateCalls = 0;
    globalThis.fetch = (async () => {
      rateCalls++;
      return new Response('secondary rate limit', {
        status: 429,
        headers: { 'Retry-After': '3600' },
      });
    }) as typeof fetch;

    await assert.rejects(
      () => downloadGitHubArchiveToWorkspace('ghs_tok', 'JoshwaBaskar/linux', 'master', existingDir),
      (err: unknown) => err instanceof GitHubApiError && err.status === 429 && err.retryAfterSeconds === 3600
    );
    assert.equal(rateCalls, 1);
    assert.equal(fs.readFileSync(path.join(existingDir, 'preserved.txt'), 'utf8'), 'do-not-delete');

    // 3. Mock oversized Content-Length -> ArchiveLimitError (413) & preserves workspace
    globalThis.fetch = (async () =>
      new Response('', {
        status: 200,
        headers: { 'Content-Length': String(200 * 1024 * 1024) },
      })) as typeof fetch;

    await assert.rejects(
      () => downloadGitHubArchiveToWorkspace('ghs_tok', 'JoshwaBaskar/linux', 'master', existingDir),
      (err: unknown) => err instanceof ArchiveLimitError && err.status === 413
    );
    assert.equal(fs.readFileSync(path.join(existingDir, 'preserved.txt'), 'utf8'), 'do-not-delete');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('OAuth callback config, CSRF cookie enforcement, installation ownership check, and guidance-only repair safety', async () => {
  const { createGitHubOAuthState, getGitHubCallbackUri } = await import('../oauthHelpers.ts');
  const { encryptSecret, redactSecrets } = await import('../security/guardrails.ts');
  const { db } = await import('../db/database.ts');
  const { server } = await createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  // Verify local vs production callback URI resolution
  const savedFrontend = process.env.FRONTEND_URL;
  const savedCallback = process.env.GITHUB_CALLBACK_URL;
  const savedNodeEnv = process.env.NODE_ENV;
  try {
    delete process.env.GITHUB_CALLBACK_URL;
    delete process.env.FRONTEND_URL;
    process.env.NODE_ENV = 'development';
    assert.equal(getGitHubCallbackUri(), 'http://localhost:3000/api/github/callback');
    process.env.NODE_ENV = 'production';
    assert.equal(getGitHubCallbackUri(), 'https://deploymind-ai.vercel.app/api/github/callback');
  } finally {
    if (savedFrontend !== undefined) process.env.FRONTEND_URL = savedFrontend;
    else delete process.env.FRONTEND_URL;
    if (savedCallback !== undefined) process.env.GITHUB_CALLBACK_URL = savedCallback;
    else delete process.env.GITHUB_CALLBACK_URL;
    if (savedNodeEnv !== undefined) process.env.NODE_ENV = savedNodeEnv;
    else delete process.env.NODE_ENV;
  }

  try {
    // 1. Register returns csrfToken & cookie auth enforces CSRF + Origin on unsafe requests
    const regRes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'csrf-user@deploymind.test',
        name: 'CSRF Tester',
        password: 'StrongPassword123!',
        provisionSamples: false,
      }),
    });
    assert.equal(regRes.status, 201);
    const setCookie = regRes.headers.get('set-cookie') || '';
    const sessionCookiePair = setCookie.split(';')[0];
    assert.ok(sessionCookiePair.startsWith('deploymind_session='));
    const regJson = (await regRes.json()) as { token: string; csrfToken: string; user: { id: number } };
    assert.ok(regJson.csrfToken && regJson.csrfToken.length === 64);

    // Unsafe request with cookie ONLY (no Origin / CSRF) -> 403
    const noCsrf = await fetch(`${baseUrl}/notifications/read-all`, {
      method: 'POST',
      headers: { Cookie: sessionCookiePair },
    });
    assert.equal(noCsrf.status, 403);

    // Unsafe request with cookie + Origin + wrong CSRF -> 403
    const badCsrf = await fetch(`${baseUrl}/notifications/read-all`, {
      method: 'POST',
      headers: {
        Cookie: sessionCookiePair,
        Origin: 'http://localhost:3000',
        'X-CSRF-Token': '0'.repeat(64),
      },
    });
    assert.equal(badCsrf.status, 403);

    // Unsafe request with cookie + Origin + valid CSRF -> 200
    const goodCsrf = await fetch(`${baseUrl}/notifications/read-all`, {
      method: 'POST',
      headers: {
        Cookie: sessionCookiePair,
        Origin: 'http://localhost:3000',
        'X-CSRF-Token': regJson.csrfToken,
      },
    });
    assert.equal(goodCsrf.status, 200);

    // 2. Guidance-only repair proposal for a TypeScript issue must NOT corrupt the .ts file with `#` comments
    const projRes = await fetch(`${baseUrl}/projects`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regJson.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'TS Repair Safety',
        files: [
          { path: 'package.json', content: JSON.stringify({ name: 'ts-safety', version: '1.0.0' }) },
          { path: 'src/app.ts', content: 'const count: number = "not-a-number";\nconsole.log(count);\n' },
        ],
      }),
    });
    assert.equal(projRes.status, 201);
    const projJson = (await projRes.json()) as { project: { id: number } };
    const detailRes = await fetch(`${baseUrl}/projects/${projJson.project.id}`, {
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    const detail = (await detailRes.json()) as { issues: Array<{ id: number; file_path: string }> };
    const tsIssue = detail.issues.find((i) => i.file_path === 'src/app.ts');
    assert.ok(tsIssue);

    const repairRes = await fetch(`${baseUrl}/issues/${tsIssue.id}/repair`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    assert.equal(repairRes.status, 201);
    const repairData = (await repairRes.json()) as {
      files: Array<{ file_path: string; proposed_content: string }>;
    };
    assert.ok(repairData.files[0].file_path.endsWith('.md'));

    // 3. Multi-tenant OAuth callback blocks linking an unowned installation_id
    const savedAppId = process.env.GITHUB_APP_ID;
    const savedAppKey = process.env.GITHUB_APP_PRIVATE_KEY;
    try {
      process.env.GITHUB_APP_ID = '12345';
      process.env.GITHUB_APP_PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----';
      const { state, nonce } = createGitHubOAuthState(regJson.user.id, 'install');
      const hijackRes = await fetch(
        `${baseUrl}/github/callback?state=${encodeURIComponent(state)}&installation_id=999999`,
        {
          headers: { Cookie: `deploymind_gh_state_nonce=${encodeURIComponent(nonce)}` },
        }
      );
      assert.equal(hijackRes.status, 403);
    } finally {
      if (savedAppId !== undefined) process.env.GITHUB_APP_ID = savedAppId;
      else delete process.env.GITHUB_APP_ID;
      if (savedAppKey !== undefined) process.env.GITHUB_APP_PRIVATE_KEY = savedAppKey;
      else delete process.env.GITHUB_APP_PRIVATE_KEY;
    }

    // 4. Seeded GitHub ghs_ token is encrypted & redacted
    assert.ok(!redactSecrets('token=ghs_1234567890abcdef1234567890').includes('ghs_1234567890'));
    assert.ok(encryptSecret('ghs_1234567890abcdef1234567890').length > 20);
    assert.ok(db.prepare('SELECT COUNT(*) AS cnt FROM oauth_states').get());
  } finally {
    server.close();
  }
});



