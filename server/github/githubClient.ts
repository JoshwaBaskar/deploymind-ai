import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import AdmZip from 'adm-zip';
import { redactSecrets, resolveSafePath } from '../security/guardrails.ts';

const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_ARCHIVE_TIMEOUT_MS = 60_000;
const MAX_RETRY_ATTEMPTS = 3;
const MAX_AUTO_WAIT_MS = 15_000;

function getMaxArchiveBytes(): number {
  const configured = Number(process.env.MAX_ARCHIVE_BYTES || 0);
  return configured > 0 ? configured : 50 * 1024 * 1024; // 50 MB compressed default
}

function getMaxWorkspaceBytes(): number {
  const configured = Number(process.env.MAX_WORKSPACE_BYTES || 0);
  return configured > 0 ? configured : 100 * 1024 * 1024; // 100 MB uncompressed default
}

function getMaxEntryBytes(): number {
  return 5 * 1024 * 1024; // 5 MB per extracted file
}

function getMaxExtractedFiles(): number {
  const configured = Number(process.env.MAX_EXTRACTED_FILES || 0);
  return configured > 0 ? configured : 2000;
}

export class GitHubApiError extends Error {
  status: number;
  retryAfterSeconds: number | null;
  rateLimitRemaining: number | null;
  rateLimitReset: number | null;
  isRateLimit: boolean;
  isSecondaryRateLimit: boolean;

  constructor(
    message: string,
    opts: {
      status: number;
      retryAfterSeconds?: number | null;
      rateLimitRemaining?: number | null;
      rateLimitReset?: number | null;
      isRateLimit?: boolean;
      isSecondaryRateLimit?: boolean;
    }
  ) {
    super(redactSecrets(message));
    this.name = 'GitHubApiError';
    this.status = opts.status;
    this.retryAfterSeconds = opts.retryAfterSeconds ?? null;
    this.rateLimitRemaining = opts.rateLimitRemaining ?? null;
    this.rateLimitReset = opts.rateLimitReset ?? null;
    this.isRateLimit = Boolean(opts.isRateLimit);
    this.isSecondaryRateLimit = Boolean(opts.isSecondaryRateLimit);
  }
}

export class ArchiveLimitError extends Error {
  status: number;
  constructor(message: string, status = 413) {
    super(message);
    this.name = 'ArchiveLimitError';
    this.status = status;
  }
}

export function validateRepoFullName(fullName: string): string {
  const trimmed = (fullName || '').trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed) || trimmed.includes('..')) {
    throw new Error(`Invalid GitHub repository identifier: "${trimmed}"`);
  }
  return trimmed;
}

export function validateBranchName(branch: string): string {
  const trimmed = (branch || '').trim();
  if (
    !trimmed ||
    trimmed.length > 200 ||
    trimmed.includes('..') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.startsWith('-') ||
    /[\s\\^~:?*[\]\0]/.test(trimmed)
  ) {
    throw new Error(`Invalid GitHub branch name: "${trimmed}"`);
  }
  return trimmed;
}

function encodeRepoPath(filePath: string): string {
  return filePath
    .replace(/^\/+/, '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function parseRetryAfterSeconds(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const numeric = Number(headerValue.trim());
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return null;
}

function parseOptionalInt(headerValue: string | null): number | null {
  if (headerValue === null || headerValue === '') return null;
  const n = Number(headerValue);
  return Number.isFinite(n) ? n : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildAuthHeaders(token: string, extra: HeadersInit = {}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'DeployMind-AI/1.0',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    ...(extra as Record<string, string>),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Executes a GitHub API request with timeouts and bounded exponential backoff for HTTP 429,
 * secondary rate limits (403 with retry-after / rate-limit message), and transient 5xx responses.
 * Never logs access tokens and never retries indefinitely.
 */
export async function ghRequestWithRetry(
  url: string,
  token: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
): Promise<Response> {
  let lastError: GitHubApiError | Error | null = null;

  for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        ...init,
        signal: controller.signal,
        headers: buildAuthHeaders(token, init.headers),
      });

      if (res.ok) {
        return res;
      }

      const retryAfterSec = parseRetryAfterSeconds(res.headers.get('retry-after'));
      const remaining = parseOptionalInt(res.headers.get('x-ratelimit-remaining'));
      const resetEpoch = parseOptionalInt(res.headers.get('x-ratelimit-reset'));

      let errBody = '';
      try {
        errBody = redactSecrets((await res.text()).slice(0, 300));
      } catch {
        errBody = '';
      }

      const isSecondary =
        /secondary rate limit|abuse detection/i.test(errBody) ||
        (res.status === 403 && retryAfterSec !== null);
      const isPrimaryRateLimit =
        res.status === 429 || (res.status === 403 && remaining === 0);
      const isRateLimit = isPrimaryRateLimit || isSecondary;
      const isTransient = res.status === 502 || res.status === 503 || res.status === 504;

      const waitHintSec =
        retryAfterSec ??
        (isPrimaryRateLimit && resetEpoch
          ? Math.max(0, Math.ceil(resetEpoch - Date.now() / 1000))
          : null);

      const errorMessage = isRateLimit
        ? `GitHub rate limit reached (HTTP ${res.status})${
            waitHintSec !== null ? `. Retry after ${waitHintSec}s` : ''
          }.`
        : `GitHub API ${res.status}: ${errBody || res.statusText}`;

      const apiErr = new GitHubApiError(errorMessage, {
        status: res.status === 403 && isRateLimit ? 429 : res.status,
        retryAfterSeconds: waitHintSec,
        rateLimitRemaining: remaining,
        rateLimitReset: resetEpoch,
        isRateLimit,
        isSecondaryRateLimit: isSecondary,
      });

      // Do not wait excessively or retry past MAX_RETRY_ATTEMPTS
      if (attempt < MAX_RETRY_ATTEMPTS && (isRateLimit || isTransient)) {
        const baseBackoffMs = Math.min(8000, 1000 * 2 ** (attempt - 1));
        const jitterMs = Math.floor(Math.random() * 250);
        const targetWaitMs = waitHintSec !== null ? waitHintSec * 1000 : baseBackoffMs + jitterMs;

        if (targetWaitMs > MAX_AUTO_WAIT_MS) {
          throw apiErr;
        }
        await sleep(Math.max(200, targetWaitMs));
        lastError = apiErr;
        continue;
      }

      throw apiErr;
    } catch (err) {
      if (err instanceof GitHubApiError) {
        throw err;
      }
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const wrapped = new Error(
        isAbort
          ? `GitHub API request timed out after ${Math.round(timeoutMs / 1000)}s`
          : redactSecrets(err instanceof Error ? err.message : 'GitHub API network error')
      );
      if (attempt < MAX_RETRY_ATTEMPTS && !isAbort) {
        await sleep(500 * attempt);
        lastError = wrapped;
        continue;
      }
      throw wrapped;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError || new Error('GitHub API request failed after retries');
}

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
  const res = await ghRequestWithRetry(url, token, init);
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'DeployMind-AI/1.0',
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
      throw new Error(redactSecrets(data.error_description || data.error || 'OAuth code exchange failed'));
    }
    return {
      accessToken: data.access_token,
      scope: data.scope || '',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchGitHubUserIdentity(userToken: string): Promise<{
  id: number;
  login: string;
  avatar_url: string;
  scopes: string;
}> {
  const res = await ghRequestWithRetry(`${GITHUB_API}/user`, userToken);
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

export interface GitHubRepoSummary {
  id: number;
  name: string;
  full_name: string;
  owner: { login: string };
  private: boolean;
  html_url: string;
  default_branch: string;
  language: string | null;
  description: string | null;
}

export async function listInstallationRepositories(installationToken: string): Promise<GitHubRepoSummary[]> {
  const all: GitHubRepoSummary[] = [];

  let page = 1;
  while (page <= 5) {
    const resp = await ghFetch<{
      total_count: number;
      repositories: GitHubRepoSummary[];
    }>(`/installation/repositories?per_page=100&page=${page}`, installationToken);
    all.push(...(resp.repositories || []));
    if (all.length >= resp.total_count || (resp.repositories || []).length < 100) break;
    page++;
  }
  return all;
}

export async function listUserOAuthRepositories(userToken: string): Promise<GitHubRepoSummary[]> {
  const all: GitHubRepoSummary[] = [];
  let page = 1;
  while (page <= 5) {
    const batch = await ghFetch<GitHubRepoSummary[]>(
      `/user/repos?sort=updated&per_page=100&page=${page}`,
      userToken
    );
    all.push(...batch);
    if (batch.length < 100) break;
    page++;
  }
  return all;
}

export async function revokeGitHubOAuthGrant(userToken: string): Promise<void> {
  const cfg = getGitHubAppConfig();
  if (!cfg.clientId || !cfg.clientSecret) return;
  const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    await fetch(`${GITHUB_API}/applications/${cfg.clientId}/grant`, {
      method: 'DELETE',
      signal: controller.signal,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/json',
        'User-Agent': 'DeployMind-AI/1.0',
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
      },
      body: JSON.stringify({ access_token: userToken }),
    });
  } catch {
    // Best-effort revocation
  } finally {
    clearTimeout(timer);
  }
}

export async function listRepoBranchesCommitsWorkflows(token: string, fullName: string) {
  const safeRepo = validateRepoFullName(fullName);
  const [branches, commits, runsResp] = await Promise.all([
    ghFetch<Array<{ name: string; commit: { sha: string } }>>(`/repos/${safeRepo}/branches?per_page=25`, token),
    ghFetch<
      Array<{
        sha: string;
        commit: { message: string; author: { name: string; date: string } };
        html_url: string;
      }>
    >(`/repos/${safeRepo}/commits?per_page=12`, token).catch(() => []),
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
    }>(`/repos/${safeRepo}/actions/runs?per_page=10`, token).catch(() => ({ workflow_runs: [] })),
  ]);

  return {
    branches,
    commits,
    workflowRuns: runsResp.workflow_runs || [],
  };
}

export async function fetchWorkflowRunJobDetails(token: string, fullName: string, runId: number): Promise<string> {
  try {
    const safeRepo = validateRepoFullName(fullName);
    const jobsResp = await ghFetch<{
      jobs: Array<{
        id: number;
        name: string;
        conclusion: string | null;
        steps?: Array<{ name: string; conclusion: string | null; number: number }>;
      }>;
    }>(`/repos/${safeRepo}/actions/runs/${runId}/jobs`, token);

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

/**
 * Downloads a GitHub repository zipball using authenticated requests, bounded retries
 * for HTTP 429 / secondary rate limits, streaming size guards, safe Zip-Slip extraction
 * into a temporary staging directory, and guaranteed temp cleanup.
 */
export async function downloadGitHubArchiveToWorkspace(
  token: string,
  fullName: string,
  branch: string,
  targetDir: string
): Promise<number> {
  const safeRepo = validateRepoFullName(fullName);
  const safeBranch = validateBranchName(branch);
  const maxArchiveBytes = getMaxArchiveBytes();
  const maxWorkspaceBytes = getMaxWorkspaceBytes();
  const maxEntryBytes = getMaxEntryBytes();
  const maxFiles = getMaxExtractedFiles();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deploymind-archive-'));
  const tempZipPath = path.join(tempRoot, 'repo.zip');
  const stagingDir = path.join(tempRoot, 'extracted');

  try {
    const url = `${GITHUB_API}/repos/${safeRepo}/zipball/${encodeURIComponent(safeBranch)}`;
    let res: Response;
    try {
      res = await ghRequestWithRetry(url, token, { method: 'GET' }, DEFAULT_ARCHIVE_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof GitHubApiError) {
        if (err.isRateLimit) {
          throw new GitHubApiError(
            `Failed to download archive for ${safeRepo}@${safeBranch}: ${err.message}`,
            {
              status: 429,
              retryAfterSeconds: err.retryAfterSeconds,
              rateLimitRemaining: err.rateLimitRemaining,
              rateLimitReset: err.rateLimitReset,
              isRateLimit: true,
              isSecondaryRateLimit: err.isSecondaryRateLimit,
            }
          );
        }
        throw new GitHubApiError(
          `Failed to download archive for ${safeRepo}@${safeBranch} (HTTP ${err.status}): ${err.message}`,
          { status: err.status }
        );
      }
      throw new Error(
        `Failed to download archive for ${safeRepo}@${safeBranch}: ${redactSecrets(
          err instanceof Error ? err.message : 'Download error'
        )}`
      );
    }

    const contentLengthHeader = parseOptionalInt(res.headers.get('content-length'));
    if (contentLengthHeader !== null && contentLengthHeader > maxArchiveBytes) {
      throw new ArchiveLimitError(
        `Repository archive for ${safeRepo}@${safeBranch} (${Math.round(
          contentLengthHeader / (1024 * 1024)
        )} MB) exceeds the ${Math.round(maxArchiveBytes / (1024 * 1024))} MB limit.`
      );
    }

    // Stream archive to disk with hard byte limit to avoid memory exhaustion on huge repos (e.g. kernel forks).
    if (res.body) {
      let downloadedBytes = 0;
      const sizeLimiter = new Transform({
        transform(chunk, _encoding, callback) {
          downloadedBytes += chunk.length;
          if (downloadedBytes > maxArchiveBytes) {
            callback(
              new ArchiveLimitError(
                `Repository archive for ${safeRepo}@${safeBranch} exceeds the ${Math.round(
                  maxArchiveBytes / (1024 * 1024)
                )} MB download limit.`
              )
            );
            return;
          }
          callback(null, chunk);
        },
      });
      const nodeReadable = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
      await pipeline(nodeReadable, sizeLimiter, fs.createWriteStream(tempZipPath));
    } else {
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length > maxArchiveBytes) {
        throw new ArchiveLimitError(
          `Repository archive for ${safeRepo}@${safeBranch} exceeds the ${Math.round(
            maxArchiveBytes / (1024 * 1024)
          )} MB download limit.`
        );
      }
      fs.writeFileSync(tempZipPath, buffer);
    }

    const stat = fs.statSync(tempZipPath);
    if (stat.size === 0) {
      throw new Error(`Downloaded archive for ${safeRepo}@${safeBranch} is empty`);
    }

    // Verify ZIP magic bytes (PK..)
    const magic = Buffer.alloc(4);
    const fd = fs.openSync(tempZipPath, 'r');
    try {
      fs.readSync(fd, magic, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (magic[0] !== 0x50 || magic[1] !== 0x4b) {
      throw new Error(`Downloaded archive for ${safeRepo}@${safeBranch} is not a valid ZIP archive`);
    }

    const zip = new AdmZip(tempZipPath);
    const entries = zip.getEntries();

    fs.mkdirSync(stagingDir, { recursive: true });
    let extractedCount = 0;
    let totalUncompressedBytes = 0;

    // Detect single top-level wrapper folder (standard GitHub zipball structure).
    const fileEntries = entries.filter((e) => !e.isDirectory);
    const firstSegments = new Set(fileEntries.map((e) => e.entryName.replace(/\\/g, '/').split('/')[0]));
    const stripTopDir =
      firstSegments.size === 1 && fileEntries.every((e) => e.entryName.replace(/\\/g, '/').includes('/'));

    for (const entry of fileEntries) {
      // Skip Unix symlink entries (mode 0120000) to avoid symlink escape attacks.
      const unixMode = (entry.header.attr >>> 16) & 0o170000;
      if (unixMode === 0o120000) continue;

      if (entry.header.size > maxEntryBytes) continue;

      let relPath = entry.entryName.replace(/\\/g, '/');
      if (stripTopDir) {
        relPath = relPath.split('/').slice(1).join('/');
      }
      if (!relPath || relPath.includes('\0') || relPath.startsWith('__MACOSX/')) continue;

      const dest = resolveSafePath(stagingDir, relPath);
      const dataBuf = entry.getData();
      if (dataBuf.length > maxEntryBytes) continue;

      totalUncompressedBytes += dataBuf.length;
      if (totalUncompressedBytes > maxWorkspaceBytes) {
        throw new ArchiveLimitError(
          `Extracted repository size for ${safeRepo}@${safeBranch} exceeds the ${Math.round(
            maxWorkspaceBytes / (1024 * 1024)
          )} MB limit.`
        );
      }

      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, dataBuf);
      extractedCount++;
      if (extractedCount >= maxFiles) break;
    }

    if (extractedCount === 0) {
      throw new Error(`Archive for ${safeRepo}@${safeBranch} contained no extractable files`);
    }

    // Safely replace targetDir only after complete extraction succeeds.
    const resolvedTarget = path.resolve(targetDir);
    fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
    const backupDir = fs.existsSync(resolvedTarget) ? `${resolvedTarget}.bak_${Date.now()}` : null;

    if (backupDir) {
      fs.renameSync(resolvedTarget, backupDir);
    }

    try {
      fs.cpSync(stagingDir, resolvedTarget, { recursive: true });
      if (backupDir) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (swapErr) {
      fs.rmSync(resolvedTarget, { recursive: true, force: true });
      if (backupDir && fs.existsSync(backupDir)) {
        fs.renameSync(backupDir, resolvedTarget);
      }
      throw swapErr;
    }

    return extractedCount;
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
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
  const { token, title, body, files } = params;
  const repoFullName = validateRepoFullName(params.repoFullName);
  const baseBranch = validateBranchName(params.baseBranch);
  const repairBranch = validateBranchName(params.repairBranch);

  const baseRef = await ghFetch<{ object: { sha: string } }>(
    `/repos/${repoFullName}/git/ref/heads/${encodeURIComponent(baseBranch)}`,
    token
  );

  let createdBranch = false;
  try {
    await ghFetch(`/repos/${repoFullName}/git/refs`, token, {
      method: 'POST',
      body: JSON.stringify({
        ref: `refs/heads/${repairBranch}`,
        sha: baseRef.object.sha,
      }),
    });
    createdBranch = true;
  } catch (err) {
    const isAlreadyExists =
      err instanceof GitHubApiError && err.status === 422 && /already exists/i.test(err.message);
    if (!isAlreadyExists) {
      throw err;
    }
  }

  try {
    for (const file of files) {
      const encodedPath = encodeRepoPath(file.filePath);
      if (encodedPath.includes('..')) {
        throw new Error(`Invalid repair file path: ${file.filePath}`);
      }
      let existingSha: string | undefined;
      try {
        const existing = await ghFetch<{ sha: string }>(
          `/repos/${repoFullName}/contents/${encodedPath}?ref=${encodeURIComponent(repairBranch)}`,
          token
        );
        existingSha = existing.sha;
      } catch (err) {
        if (err instanceof GitHubApiError && err.status === 404) {
          existingSha = undefined;
        } else {
          throw err;
        }
      }

      await ghFetch(`/repos/${repoFullName}/contents/${encodedPath}`, token, {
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
  } catch (err) {
    // Roll back newly created remote branch if commits or PR creation fail
    if (createdBranch) {
      await ghFetch(
        `/repos/${repoFullName}/git/refs/heads/${encodeURIComponent(repairBranch)}`,
        token,
        { method: 'DELETE' }
      ).catch(() => {});
    }
    throw err;
  }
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
