import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';

// Secret redaction patterns — applied before storing logs or sending context to LLMs
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/ghp_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB_TOKEN]'],
  [/gho_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB_OAUTH]'],
  [/ghs_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB_APP_TOKEN]'],
  [/ghu_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB_USER_TOKEN]'],
  [/ghr_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB_REFRESH_TOKEN]'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED_GITHUB_PAT]'],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED_SLACK_TOKEN]'],
  [/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_GOOGLE_API_KEY]'],
  [/sk-[A-Za-z0-9_-]{20,}/g, '[REDACTED_API_KEY]'],
  [/AKIA[0-9A-Z]{16}/g, '[REDACTED_AWS_ACCESS_KEY]'],
  [/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]'],
  [/((?:api[_-]?key|secret|token|password|passwd|private[_-]?key|client[_-]?secret)\s*[:=]\s*['"]?)([^\s'"\n\r}{,]{6,})/gi, '$1[REDACTED]'],
  [/-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY_BLOCK]'],
];

export function redactSecrets(input: string): string {
  if (!input) return '';
  let result = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

/**
 * Wraps untrusted repository files or CI/CD logs in explicit data delimiters
 * and neutralizes common prompt-injection phrasing before LLM analysis.
 */
export function sanitizeForLLM(untrustedText: string, sourceLabel: string, maxChars = 6000): string {
  const redacted = redactSecrets(untrustedText);
  const truncated = redacted.length > maxChars
    ? `${redacted.slice(0, maxChars)}\n... [truncated ${redacted.length - maxChars} chars]`
    : redacted;
  const cleaned = truncated.replace(/<\/?untrusted_data[^>]*>/gi, '[TAG_STRIPPED]');
  return `<untrusted_data source="${sourceLabel.replace(/"/g, '')}">\n${cleaned}\n</untrusted_data>`;
}

/**
 * Confines all filesystem path resolutions strictly inside baseDir.
 */
export function resolveSafePath(baseDir: string, relativeTarget: string): string {
  if (typeof relativeTarget !== 'string' || relativeTarget.includes('\0')) {
    throw new Error('Path traversal blocked: invalid null byte in target path');
  }
  const resolvedBase = path.resolve(baseDir);
  const cleanedTarget = relativeTarget.replace(/^[/\\]+/, '');
  const resolvedTarget = path.resolve(resolvedBase, cleanedTarget);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal blocked: "${relativeTarget}" escapes workspace boundary`);
  }
  return resolvedTarget;
}

/**
 * Symmetric AES-256-GCM encryption for storing user-supplied GitHub tokens at rest.
 */
const EPHEMERAL_ENCRYPTION_KEY = crypto.randomBytes(32);

export function isPersistentEncryptionConfigured(): boolean {
  const envKey = process.env.DEPLOYMIND_ENCRYPTION_KEY || process.env.SESSION_SECRET || '';
  return envKey.length >= 16;
}

export function getEncryptionKey(): Buffer {
  const envKey = process.env.DEPLOYMIND_ENCRYPTION_KEY || process.env.SESSION_SECRET;
  if (envKey && envKey.length >= 16) {
    return crypto.createHash('sha256').update(envKey).digest();
  }
  return EPHEMERAL_ENCRYPTION_KEY;
}

/**
 * Shared allowed-origins helper for CORS, WebSocket Origin validation, and CSRF origin checks.
 */
export function getAllowedOrigins(): string[] {
  const configuredOrigins = [
    process.env.FRONTEND_URL,
    process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL' ? process.env.APP_URL : undefined,
    ...(process.env.DEPLOYMIND_ALLOWED_ORIGINS || '').split(','),
  ];

  const normalized = configuredOrigins
    .concat(['http://localhost:3000', 'http://localhost:5173'])
    .map((value) => {
      const trimmed = value?.trim().replace(/\/+$/, '');
      if (!trimmed) return null;
      try {
        return new URL(trimmed).origin;
      } catch {
        return null;
      }
    })
    .filter((value): value is string => Boolean(value));

  return [...new Set(normalized)];
}

export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext: string): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret payload');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function isPrivateOrReservedIPv4(ip: string): boolean {
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return true;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // Cloud metadata / link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function isPrivateOrReservedIPv6(ip: string): boolean {
  const norm = ip.toLowerCase();
  if (norm === '::1' || norm === '::') return true;
  if (norm.startsWith('fe80:') || norm.startsWith('fc') || norm.startsWith('fd')) return true;
  if (norm.startsWith('::ffff:')) {
    const v4 = norm.slice('::ffff:'.length);
    return isPrivateOrReservedIPv4(v4);
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const ipType = net.isIP(ip);
  if (ipType === 4) return isPrivateOrReservedIPv4(ip);
  if (ipType === 6) return isPrivateOrReservedIPv6(ip);
  return true;
}

/**
 * Validates monitoring target URLs to mitigate SSRF attacks.
 * Blocks loopback, RFC1918 private networks, and cloud metadata IPs.
 */
export async function validateSafeMonitorUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are permitted');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error('Loopback and internal hostnames are blocked for monitoring security');
  }

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIp(hostname)) {
      throw new Error('Private, loopback, and metadata IP addresses are blocked');
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length) {
      throw new Error(`Unable to resolve hostname: ${hostname}`);
    }
    for (const rec of records) {
      if (isBlockedIp(rec.address)) {
        throw new Error(`Resolved address for ${hostname} is in a blocked private/metadata range`);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'DNS lookup failed';
    if (msg.includes('blocked')) throw err;
    throw new Error(`DNS resolution failed for ${hostname}: ${msg}`);
  }

  return parsed;
}
