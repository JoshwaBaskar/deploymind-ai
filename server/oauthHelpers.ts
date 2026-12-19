import crypto from 'node:crypto';
import type { Request } from 'express';
import { db } from './db/database.ts';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;

export interface PendingOAuthState {
  userId: number;
  mode: 'oauth' | 'install';
  nonceHash: string;
  expiresAt: number;
}

export const GITHUB_STATE_COOKIE_NAME = 'deploymind_gh_state_nonce';

export function getAppUrl(): string {
  const raw = process.env['APP_URL'];
  if (!raw || raw === 'MY_APP_URL') {
    const port = process.env['DEFAULT_APP_PORT'] || process.env['PORT'] || 3000;
    return `http://localhost:${port}`;
  }
  return raw.replace(/\/+$/, '');
}

/**
 * Resolves the GitHub OAuth callback URI without conflating local and production configs:
 * 1. Explicit GITHUB_CALLBACK_URL if provided.
 * 2. FRONTEND_URL + /api/github/callback if configured.
 * 3. Production default https://deploymind-ai.vercel.app/api/github/callback when NODE_ENV=production.
 * 4. Local development fallback getAppUrl() + /api/github/callback (http://localhost:3000/api/github/callback).
 */
export function getGitHubCallbackUri(): string {
  const explicit = (process.env['GITHUB_CALLBACK_URL'] || '').trim().replace(/\/+$/, '');
  if (explicit) {
    return explicit;
  }

  const frontendUrl = (process.env['FRONTEND_URL'] || '').trim().replace(/\/+$/, '');
  if (frontendUrl) {
    return `${frontendUrl}/api/github/callback`;
  }

  if (process.env.NODE_ENV === 'production') {
    return 'https://deploymind-ai.vercel.app/api/github/callback';
  }

  return `${getAppUrl()}/api/github/callback`;
}

export function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (forwardedProto === 'https') return true;
  if (forwardedProto === 'http') return false;
  return process.env.NODE_ENV === 'production';
}

export function getOAuthStateCookieOptions(req: Request) {
  return {
    httpOnly: true,
    secure: isSecureRequest(req),
    // 'lax' is sent on top-level cross-site GET redirects (GitHub callback) and prevents CSRF on subrequests.
    sameSite: 'lax' as const,
    path: '/api/github/callback',
    maxAge: STATE_TTL_MS,
  };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function pruneExpiredOAuthStates(now: number): void {
  try {
    db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').run(now);
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM oauth_states').get() as { cnt: number };
    if (countRow.cnt >= MAX_PENDING_STATES) {
      const excess = countRow.cnt - MAX_PENDING_STATES + 1;
      db.prepare(
        'DELETE FROM oauth_states WHERE state IN (SELECT state FROM oauth_states ORDER BY expires_at ASC LIMIT ?)'
      ).run(excess);
    }
  } catch {
    // Ignore cleanup errors if table is not yet initialized in isolated unit test
  }
}

export function createGitHubOAuthState(
  userId: number,
  mode: 'oauth' | 'install' = 'oauth'
): { state: string; nonce: string } {
  const now = Date.now();
  pruneExpiredOAuthStates(now);

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const expiresAt = now + STATE_TTL_MS;

  db.prepare(
    `INSERT INTO oauth_states (state, user_id, mode, nonce_hash, expires_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(state, userId, mode, sha256Hex(nonce), expiresAt);

  return { state, nonce };
}

export function consumeGitHubOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): PendingOAuthState | null {
  if (!incomingState || !cookieNonce || incomingState.length < 16 || cookieNonce.length < 16) {
    return null;
  }

  const row = db
    .prepare('SELECT state, user_id, mode, nonce_hash, expires_at FROM oauth_states WHERE state = ?')
    .get(incomingState) as
    | { state: string; user_id: number; mode: string; nonce_hash: string; expires_at: number }
    | undefined;

  if (!row) return null;

  // Atomic single-use deletion: if changes === 0, another concurrent request already consumed it.
  const del = db.prepare('DELETE FROM oauth_states WHERE state = ?').run(incomingState);
  if (Number(del.changes || 0) === 0) return null;

  if (row.expires_at <= Date.now()) return null;

  const expectedBuf = Buffer.from(row.nonce_hash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) return null;

  return {
    userId: row.user_id,
    mode: row.mode === 'install' ? 'install' : 'oauth',
    nonceHash: row.nonce_hash,
    expiresAt: row.expires_at,
  };
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function renderGitHubCallbackHtml(success: boolean, detail?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: 'github', detail: detail || 'Connected' }
    : { type: 'OAUTH_AUTH_ERROR', provider: 'github', error: detail || 'GitHub authorization failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'GitHub authorization complete. This window will close automatically.'
    : 'GitHub authorization did not complete. You may close this window and retry.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>DeployMind GitHub Authorization</title></head>
  <body style="font-family:system-ui,sans-serif;background:#020617;color:#e2e8f0;padding:24px;">
    <script>
      (function () {
        var msg = ${safeJson};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(msg, window.location.origin);
            setTimeout(function () { window.close(); }, 150);
          } else {
            window.location.href = '/github';
          }
        } catch (err) {
          window.location.href = '/github';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
