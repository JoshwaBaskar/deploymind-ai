import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;

export interface PendingOAuthState {
  userId: number;
  mode: 'oauth' | 'install';
  nonceHash: string;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __deploymindGithubOAuthStates?: Map<string, PendingOAuthState>;
};

const pendingStates = (globalStore.__deploymindGithubOAuthStates ??= new Map());

export const GITHUB_STATE_COOKIE_NAME = 'deploymind_gh_state_nonce';

export function getAppUrl(): string {
  const raw = process.env['APP_URL'];
  if (!raw || raw === 'MY_APP_URL') {
    const port = process.env['DEFAULT_APP_PORT'] || process.env['PORT'] || 3000;
    return `http://localhost:${port}`;
  }
  return raw.replace(/\/+$/, '');
}

export function getGitHubCallbackUri(): string {
  const frontendUrl = (
    process.env.FRONTEND_URL || 'https://deploymind-ai.vercel.app'
  ).replace(/\/+$/, '');

  return `${frontendUrl}/api/github/callback`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createGitHubOAuthState(
  userId: number,
  mode: 'oauth' | 'install' = 'oauth'
): { state: string; nonce: string } {
  const now = Date.now();
  for (const [k, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    userId,
    mode,
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeGitHubOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): PendingOAuthState | null {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(incomingState);
  if (!entry) return null;
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) return null;
  return entry;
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
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/repositories';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
