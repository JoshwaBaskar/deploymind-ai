import crypto from 'node:crypto';
import AdmZip from 'adm-zip';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets, resolveSafePath } from '../security/guardrails.ts';

const GITHUB_API = 'https://api.github.com';

export interface GitHubAppConfigStatus {
  oauthConfigured: boolean;
  appAuthConfigured: boolean;
  webhookConfigured: boolean;
  appSlug: string;
  missingVars: string[];
}

export function getGitHubAppConfig() {
  const appId = (process.env['GITHUB_APP_ID'] || '').trim();
  const appSlug = (process.env['GITHUB_APP_SLUG'] || '').trim();
  const rawPrivateKey = (process.env['GITHUB_APP_PRIVATE_KEY'] || '').trim();
  const privateKey = rawPrivateKey ? rawPrivateKey.replace(/\\n/g, '\n') : '';
  const clientId = (process.env['GITHUB_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['GITHUB_CLIENT_SECRET'] || '').trim();
  const webhookSecret = (process.env['GITHUB_WEBHOOK_SECRET'] || '').trim();

  return {
    appId,
    appSlug,
    privateKey,
    clientId,
    clientSecret,
    webhookSecret,
  };
}

export function getGitHubConfigStatus(): GitHubAppConfigStatus {
  const cfg = getGitHubAppConfig();
  const missingVars: string[] = [];
  if (!cfg.clientId) missingVars.push('GITHUB_CLIENT_ID');
  if (!cfg.clientSecret) missingVars.push('GITHUB_CLIENT_SECRET');
  if (!cfg.appId) missingVars.push('GITHUB_APP_ID');
  if (!cfg.appSlug) missingVars.push('GITHUB_APP_SLUG');
  if (!cfg.privateKey) missingVars.push('GITHUB_APP_PRIVATE_KEY');
  if (!cfg.webhookSecret) missingVars.push('GITHUB_WEBHOOK_SECRET');

  return {
    oauthConfigured: Boolean(cfg.clientId && cfg.clientSecret),
    appAuthConfigured: Boolean(cfg.appId && cfg.privateKey && cfg.appSlug),
    webhookConfigured: Boolean(cfg.webhookSecret),
    appSlug: cfg.appSlug,
    missingVars,
  };
}

/**
 * Generates a short-lived RS256 JWT signed by the GitHub App's RSA private key.
 * Used strictly server-side to mint installation access tokens and inspect installations.
 */
export function signGitHubAppJwt(appId: string, privateKeyPem: string): string {
  if (!appId || !privateKeyPem) {
    throw new Error('GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY are required to sign GitHub App JWTs');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iat: nowSec - 60,
      exp: nowSec + 540, // 9 minutes (GitHub max is 10 minutes)
      iss: appId,
    })
  ).toString('base64url');

  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), privateKeyPem)
    .toString('base64url');

  return `${signingInput}.${signature}`;
}

async function ghFetch<T>(endpoint: string, token: string, init: RequestInit = {}): Promise<T> {
  const url = endpoint.startsWith('http') ? endpoint : `${GITHUB_API}${endpoint}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'DeployMind-AI/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub API ${res.status}: ${redactSecrets(errText.slice(0, 240))}`);
  }
  if (res.status === 204) return {} as T;
  return (await res.json()) as T;
}

/**
 * Generates a short-lived GitHub App Installation Access Token server-side on demand.
 * Never persisted in the database or exposed to the frontend/LLM.
 */
export async function createInstallationAccessToken(installationId: number): Promise<{
  token: string;
  expiresAt: string;
  permissions: Record<string, string>;
  repositorySelection: string;
}> {
  const cfg = getGitHubAppConfig();
  const jwt = signGitHubAppJwt(cfg.appId, cfg.privateKey);
  const resp = await ghFetch<{
    token: string;
    expires_at: string;
    permissions?: Record<string, string>;
    repository_selection?: string;
  }>(`/app/installations/${installationId}/access_tokens`, jwt, {
    method: 'POST',
  });
  return {
    token: resp.token,
    expiresAt: resp.expires_at,
    permissions: resp.permissions || {},
    repositorySelection: resp.repository_selection || 'selected',
  };
}

export async function getInstallationMetadata(installationId: number) {
  const cfg = getGitHubAppConfig();
  const jwt = signGitHubAppJwt(cfg.appId, cfg.privateKey);
  return ghFetch<{
    id: number;
    account: { login: string; type: string; avatar_url: string };
    repository_selection: string;
    permissions: Record<string, string>;
    suspended_at: string | null;
  }>(`/app/installations/${installationId}`, jwt);
}

export async function exchangeOAuthCodeForUserToken(
  code: string,
  redirectUri: string
): Promise<{ accessToken: string; scope: string }> {
  const cfg = getGitHubAppConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are not configured');
  }

  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
  });

  const data = (await res.json()) as {
    access_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'OAuth code exchange failed');
  }
  return {
    accessToken: data.access_token,
    scope: data.scope || '',
  };
}

export async function fetchGitHubUserIdentity(userToken: string): Promise<{
  id: number;
  login: string;
  avatar_url: string;
  scopes: string;
}> {
  const res = await fetch(`${GITHUB_API}/user`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${userToken}`,
      'User-Agent': 'DeployMind-AI/1.0',
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub user profile fetch failed (HTTP ${res.status})`);
  }
  const user = (await res.json()) as { id: number; login: string; avatar_url: string };
  const scopes = res.headers.get('x-oauth-scopes') || 'github-app-user';
  return {
    id: user.id,
    login: user.login,
    avatar_url: user.avatar_url,
    scopes,
  };
}

export async function listUserAppInstallations(userToken: string) {
  const resp = await ghFetch<{
    installations: Array<{
      id: number;
      app_id: number;
      account: { login: string; type: string; avatar_url: string };
      repository_selection: string;
      permissions: Record<string, string>;
      suspended_at: string | null;
    }>;
  }>('/user/installations?per_page=50', userToken);

  const cfg = getGitHubAppConfig();
  const targetAppId = cfg.appId ? Number(cfg.appId) : null;
  const list = resp.installations || [];
  return targetAppId ? list.filter((i) => i.app_id === targetAppId) : list;
}

export async function listInstallationRepositories(installationToken: string) {
  const all: Array<{
    id: number;
    name: string;
    full_name: string;
    owner: { login: string };
    private: boolean;
    html_url: string;
    default_branch: string;
    language: string | null;
    description: string | null;
  }> = [];

  let page = 1;
  while (page <= 5) {
    const resp = await ghFetch<{
      total_count: number;
      repositories: Array<{
        id: number;
        name: string;
        full_name: string;
        owner: { login: string };
        private: boolean;
        html_url: string;
        default_branch: string;
        language: string | null;
        description: string | null;
      }>;
    }>(`/installation/repositories?per_page=100&page=${page}`, installationToken);
    all.push(...(resp.repositories || []));
    if (all.length >= resp.total_count || (resp.repositories || []).length < 100) break;
    page++;
  }
  return all;
}

export async function listUserOAuthRepositories(userToken: string) {
  return ghFetch<
    Array<{
      id: number;
      name: string;
      full_name: string;
      owner: { login: string };
      private: boolean;
      html_url: string;
      default_branch: string;
      language: string | null;
      description: string | null;
    }>
  >('/user/repos?sort=updated&per_page=50', userToken);
}

export async function revokeGitHubOAuthGrant(userToken: string): Promise<void> {
  const cfg = getGitHubAppConfig();
  if (!cfg.clientId || !cfg.clientSecret) return;
  const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64');
  await fetch(`${GITHUB_API}/applications/${cfg.clientId}/grant`, {
    method: 'DELETE',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/json',
      'User-Agent': 'DeployMind-AI/1.0',
    },
    body: JSON.stringify({ access_token: userToken }),
  }).catch(() => {});
}

export async function listRepoBranchesCommitsWorkflows(token: string, fullName: string) {
  const [branches, commits, runsResp] = await Promise.all([
    ghFetch<Array<{ name: string; commit: { sha: string } }>>(`/repos/${fullName}/branches?per_page=25`, token),
    ghFetch<
      Array<{
        sha: string;
        commit: { message: string; author: { name: string; date: string } };
        html_url: string;
      }>
    >(`/repos/${fullName}/commits?per_page=12`, token).catch(() => []),
    ghFetch<{
      workflow_runs: Array<{
        id: number;
        name: string;
        status: string;
        conclusion: string | null;
        head_branch: string;
        head_sha: string;
        html_url: string;
        created_at: string;
      }>;
    }>(`/repos/${fullName}/actions/runs?per_page=10`, token).catch(() => ({ workflow_runs: [] })),
  ]);

  return {
    branches,
    commits,
    workflowRuns: runsResp.workflow_runs || [],
  };
}

export async function fetchWorkflowRunJobDetails(token: string, fullName: string, runId: number): Promise<string> {
  try {
    const jobsResp = await ghFetch<{
      jobs: Array<{
        id: number;
        name: string;
        conclusion: string | null;
        steps?: Array<{ name: string; conclusion: string | null; number: number }>;
      }>;
    }>(`/repos/${fullName}/actions/runs/${runId}/jobs`, token);

    const failedJobs = (jobsResp.jobs || []).filter((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out');
    const summaryLines: string[] = [];
    for (const job of failedJobs.length ? failedJobs : jobsResp.jobs || []) {
      const failedSteps = (job.steps || []).filter((s) => s.conclusion === 'failure');
      summaryLines.push(
        `Job "${job.name}" (${job.conclusion || 'unknown'}): failed steps: ${
          failedSteps.map((s) => `#${s.number} ${s.name}`).join(', ') || 'none listed'
        }`
      );
    }
    return redactSecrets(summaryLines.join('\n'));
  } catch {
    return 'Unable to retrieve workflow job breakdown with current token permissions.';
  }
}

export async function downloadGitHubArchiveToWorkspace(
  token: string,
  fullName: string,
  branch: string,
  targetDir: string
): Promise<number> {
  const res = await fetch(`${GITHUB_API}/repos/${fullName}/zipball/${encodeURIComponent(branch)}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'DeployMind-AI/1.0',
    },
  });
  if (!res.ok) {
    throw new Error(`Failed to download archive for ${fullName}@${branch} (HTTP ${res.status})`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();

  fs.mkdirSync(targetDir, { recursive: true });
  let extractedCount = 0;

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const parts = entry.entryName.split('/');
    const relPath = parts.length > 1 ? parts.slice(1).join('/') : entry.entryName;
    if (!relPath || relPath.includes('\0')) continue;
    const dest = resolveSafePath(targetDir, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.getData());
    extractedCount++;
    if (extractedCount > 1500) break;
  }
  return extractedCount;
}

export async function createGitHubRepairPullRequest(params: {
  token: string;
  repoFullName: string;
  baseBranch: string;
  repairBranch: string;
  title: string;
  body: string;
  files: Array<{ filePath: string; content: string }>;
}): Promise<{ prNumber: number; prUrl: string }> {
  const { token, repoFullName, baseBranch, repairBranch, title, body, files } = params;

  const baseRef = await ghFetch<{ object: { sha: string } }>(
    `/repos/${repoFullName}/git/ref/heads/${encodeURIComponent(baseBranch)}`,
    token
  );

  try {
    await ghFetch(`/repos/${repoFullName}/git/refs`, token, {
      method: 'POST',
      body: JSON.stringify({
        ref: `refs/heads/${repairBranch}`,
        sha: baseRef.object.sha,
      }),
    });
  } catch {
    // Branch may already exist
  }

  for (const file of files) {
    let existingSha: string | undefined;
    try {
      const existing = await ghFetch<{ sha: string }>(
        `/repos/${repoFullName}/contents/${file.filePath}?ref=${encodeURIComponent(repairBranch)}`,
        token
      );
      existingSha = existing.sha;
    } catch {
      existingSha = undefined;
    }

    await ghFetch(`/repos/${repoFullName}/contents/${file.filePath}`, token, {
      method: 'PUT',
      body: JSON.stringify({
        message: `[DeployMind AI] ${title}`,
        content: Buffer.from(file.content, 'utf8').toString('base64'),
        branch: repairBranch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    });
  }

  const pr = await ghFetch<{ number: number; html_url: string }>(`/repos/${repoFullName}/pulls`, token, {
    method: 'POST',
    body: JSON.stringify({
      title,
      head: repairBranch,
      base: baseBranch,
      body,
    }),
  });

  return { prNumber: pr.number, prUrl: pr.html_url };
}

export function verifyGitHubWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!secret || !signatureHeader) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHeader, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
