
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../db/database.ts';

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: string;
  avatar_url: string | null;
  created_at: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
  sessionTokenHash?: string;
}

export type ProjectAccessLevel = 'read' | 'write' | 'approve' | 'admin';

const PERM_RANK: Record<ProjectAccessLevel, number> = {
  read: 1,
  write: 2,
  approve: 3,
  admin: 4,
};

const TEAM_ROLE_MAP: Record<string, ProjectAccessLevel> = {
  viewer: 'read',
  engineer: 'write',
  maintainer: 'approve',
  admin: 'admin',
  owner: 'admin',
};

const SESSION_COOKIE_NAME = 'deploymind_session';
const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;


function getAllowedOrigins(): string[] {
  const configuredOrigins = [
    process.env.FRONTEND_URL,
    ...(process.env.DEPLOYMIND_ALLOWED_ORIGINS || '').split(','),
  ];

  return [
    ...new Set(
      [
        ...configuredOrigins,
        'http://localhost:3000',
        'http://localhost:5173',
      ]
        .map((value) => value?.trim().replace(/\/+$/, ''))
        .filter((value): value is string => Boolean(value))
    ),
  ];
}


export function getUserProjectAccess(
  projectId: number,
  userId: number
): ProjectAccessLevel | null {
  const project = db
    .prepare('SELECT id, user_id, organization_id FROM projects WHERE id = ?')
    .get(projectId) as {
      id: number;
      user_id: number;
      organization_id: number | null;
    } | undefined;

  if (!project) return null;
  if (project.user_id === userId) return 'admin';

  const explicit = db
    .prepare(
      'SELECT permission FROM repository_permissions WHERE project_id = ? AND user_id = ?'
    )
    .get(projectId, userId) as { permission: string } | undefined;

  let best: ProjectAccessLevel | null = null;

  if (explicit && explicit.permission in PERM_RANK) {
    best = explicit.permission as ProjectAccessLevel;
  }

  if (project.organization_id) {
    const member = db
      .prepare(
        'SELECT role FROM team_memberships WHERE organization_id = ? AND user_id = ?'
      )
      .get(project.organization_id, userId) as { role: string } | undefined;

    if (member) {
      const mapped = TEAM_ROLE_MAP[member.role] || 'read';

      if (!best || PERM_RANK[mapped] > PERM_RANK[best]) {
        best = mapped;
      }
    }
  }

  return best;
}

export function hasProjectAccess(
  projectId: number,
  userId: number,
  requiredLevel: ProjectAccessLevel = 'read'
): boolean {
  const level = getUserProjectAccess(projectId, userId);

  if (!level) return false;

  return PERM_RANK[level] >= PERM_RANK[requiredLevel];
}

export function assertProjectAccess(
  projectId: number,
  userId: number,
  requiredLevel: ProjectAccessLevel,
  res: Response
): ProjectAccessLevel | null {
  if (!Number.isSafeInteger(projectId) || projectId <= 0) {
    res.status(400).json({ error: 'Invalid project ID' });
    return null;
  }

  const level = getUserProjectAccess(projectId, userId);

  if (!level) {
    res.status(404).json({ error: 'Project not found' });
    return null;
  }

  if (PERM_RANK[level] < PERM_RANK[requiredLevel]) {
    res.status(403).json({
      error: `Insufficient project permissions: requires '${requiredLevel}' access (current: '${level}')`,
    });
    return null;
  }

  return level;
}

export function accessibleProjectsClause(alias = 'p'): string {
  return `(${alias}.user_id = ? OR EXISTS (SELECT 1 FROM repository_permissions rp WHERE rp.project_id = ${alias}.id AND rp.user_id = ?) OR (${alias}.organization_id IS NOT NULL AND EXISTS (SELECT 1 FROM team_memberships tm WHERE tm.organization_id = ${alias}.organization_id AND tm.user_id = ?)))`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');

  return `${salt}:${derived}`;
}

export function verifyPassword(
  password: string,
  storedHash: string
): boolean {
  const parts = storedHash.split(':');

  if (parts.length !== 2) return false;

  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);

  if (keyBuf.length !== derivedBuf.length) return false;

  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSessionForUser(
  userId: number
): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);

  const expiresAt = new Date(
    Date.now() + SESSION_DURATION_MS
  ).toISOString();

  db.prepare(
    'INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)'
  ).run(userId, tokenHash, expiresAt);

  return { token, expiresAt };
}

export function createCsrfToken(sessionToken: string): string {
  const secret = process.env.DEPLOYMIND_ENCRYPTION_KEY;

  if (!secret) {
    throw new Error(
      'DEPLOYMIND_ENCRYPTION_KEY is required for CSRF protection'
    );
  }

  return crypto
    .createHmac('sha256', secret)
    .update(`deploymind-csrf:${sessionToken}`)
    .digest('hex');
}

export function verifyCsrfToken(
  sessionToken: string,
  suppliedToken: string
): boolean {
  if (
    !sessionToken ||
    typeof suppliedToken !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(suppliedToken)
  ) {
    return false;
  }

  const expectedToken = createCsrfToken(sessionToken);

  return crypto.timingSafeEqual(
    Buffer.from(expectedToken, 'hex'),
    Buffer.from(suppliedToken, 'hex')
  );
}

export function verifyBearerToken(token: string): AuthUser | null {
  if (!token || token.length < 16) return null;

  const tokenHash = hashToken(token);

  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, u.avatar_url, u.created_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as unknown as (AuthUser & { expires_at: string }) | undefined;

  if (!row) return null;

  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    avatar_url: row.avatar_url,
    created_at: row.created_at,
  };
}

export function pruneExpiredSessions(): number {
  try {
    const result = db
      .prepare('DELETE FROM sessions WHERE expires_at < ?')
      .run(new Date().toISOString());

    return Number(result.changes || 0);
  } catch {
    return 0;
  }
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization;

  const bearerToken =
    header && header.startsWith('Bearer ')
      ? header.slice('Bearer '.length).trim()
      : '';

  const cookieToken =
    req.cookies?.[SESSION_COOKIE_NAME] || '';

  const token = bearerToken || cookieToken;

  if (!token) {
    res.status(401).json({
      error: 'Authentication required',
      detail: 'Missing session token',
    });
    return;
  }

  // Cookie-authenticated unsafe requests require origin and CSRF validation.
  if (
    !bearerToken &&
    !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
  ) {
    const origin = req.headers.origin;
    const allowedOrigins = getAllowedOrigins();

    if (!origin || !allowedOrigins.includes(origin)) {
      res.status(403).json({ error: 'Invalid request origin' });
      return;
    }

    const csrfToken = req.headers['x-csrf-token'];

    if (
      typeof csrfToken !== 'string' ||
      !verifyCsrfToken(token, csrfToken)
    ) {
      res.status(403).json({
        error: 'Invalid or missing CSRF token',
      });
      return;
    }
  }

  const user = verifyBearerToken(token);

  if (!user) {
    res.status(401).json({
      error: 'Invalid or expired session token',
    });
    return;
  }

  req.user = user;
  req.sessionTokenHash = hashToken(token);

  next();
}

export function requireRole(...allowedRoles: string[]) {
  return (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({
        error: 'Insufficient role permissions for this operation',
      });
      return;
    }

    next();
  };
}

export function recordAuditLog(
  userId: number | null,
  action: string,
  resourceType: string,
  resourceId: string | number | null,
  details: Record<string, unknown>,
  ipAddress?: string
): void {
  try {
    db.prepare(
      `INSERT INTO audit_logs (user_id, action, resource_type, resource_id, details_json, ip_address)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      action,
      resourceType,
      resourceId !== null && resourceId !== undefined
        ? String(resourceId)
        : null,
      JSON.stringify(details),
      ipAddress ?? null
    );
  } catch {
    // Audit log failures should not crash non-critical reads.
  }
}
