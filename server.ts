
import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import { WebSocketServer } from 'ws';
import { subscribeTaskSocket } from './server/agents/orchestrator.ts';
import { closeDatabaseSafely, db, initializeDatabase } from './server/db/database.ts';
import { createApiRouter } from './server/routes/api.ts';
import {
  hasProjectAccess,
  pruneExpiredSessions,
  verifyBearerToken,
} from './server/security/auth.ts';
import { getAllowedOrigins, isPersistentEncryptionConfigured } from './server/security/guardrails.ts';

export async function createServer() {
  initializeDatabase();
  pruneExpiredSessions();

  if (process.env.NODE_ENV === 'production' && !isPersistentEncryptionConfigured()) {
    console.warn(
      '[DeployMind] WARNING: DEPLOYMIND_ENCRYPTION_KEY is not configured. Stored GitHub tokens use an ephemeral key and will require re-authorization after server restarts.'
    );
  }

  const app = express();

  // CORS configuration (shared allowlist with CSRF and WebSocket checks)
  app.use((req, res, next) => {
    const allowedOrigins = getAllowedOrigins();
    const origin = req.headers.origin;

    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET, POST, PUT, PATCH, DELETE, OPTIONS'
      );
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-CSRF-Token'
      );
    }

    if (req.method === 'OPTIONS') {
      if (!origin || !allowedOrigins.includes(origin)) {
        res.sendStatus(403);
        return;
      }

      res.sendStatus(204);
      return;
    }

    next();
  });

  // Proxy and security settings
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=()'
    );
    next();
  });

  // Request body parsing
  app.use(
    express.json({
      limit: '5mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  // Cookie parsing
  app.use(cookieParser());

  // API cache protection
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // API routes
  app.use('/api', createApiRouter());

  // API 404 handler
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Structured error handler
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!err) {
        next();
        return;
      }

      const errObj = err as {
        code?: string;
        type?: string;
        message?: string;
        status?: number;
      };

      if (errObj.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: 'Uploaded ZIP archive exceeds the 25 MB maximum size limit',
        });
        return;
      }

      if (errObj.type === 'entity.parse.failed') {
        res.status(400).json({ error: 'Malformed JSON request body' });
        return;
      }

      const status = errObj.status && errObj.status >= 400 && errObj.status < 600 ? errObj.status : 500;
      if (status >= 500) {
        console.error('[DeployMind] Unhandled server error:', errObj.message || err);
        res.status(status).json({ error: 'Internal server error' });
        return;
      }

      res.status(status).json({
        error: errObj.message || 'Request failed',
      });
    }
  );

  // Frontend serving
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd && process.env.NODE_ENV !== 'test') {
    const { createServer: createViteServer } = await import('vite');

    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(vite.middlewares);
  } else if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');

    app.use(express.static(distDir));

    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // HTTP and WebSocket servers
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url || '/', 'http://localhost');

    if (!reqUrl.pathname.startsWith('/ws/agent')) {
      socket.destroy();
      return;
    }

    const originHeader = request.headers.origin;
    const hostHeader = request.headers.host;

    if (originHeader) {
      try {
        const originUrl = new URL(originHeader);
        const allowedOrigins = getAllowedOrigins();
        const matchesHost = Boolean(hostHeader && originUrl.host === hostHeader);
        const matchesAllowlist = allowedOrigins.includes(originUrl.origin);

        if (!matchesHost && !matchesAllowlist) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
      } catch {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    const token = reqUrl.searchParams.get('token') || '';
    const user = verifyBearerToken(token);

    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const parts = reqUrl.pathname.split('/').filter(Boolean);
    const taskId = parts[2] || '*';

    if (taskId !== '*') {
      const numericTaskId = Number(taskId);

      if (!Number.isSafeInteger(numericTaskId) || numericTaskId <= 0) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }

      const taskRow = db
        .prepare('SELECT project_id FROM agent_tasks WHERE id = ?')
        .get(numericTaskId) as { project_id: number } | undefined;

      if (
        !taskRow ||
        !hasProjectAccess(taskRow.project_id, user.id, 'read')
      ) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      subscribeTaskSocket(taskId, user.id, ws);

      ws.send(
        JSON.stringify({
          event: 'connected',
          taskId,
          userId: user.id,
        })
      );
    });
  });

  // Periodic session cleanup
  const sessionCleanupTimer = setInterval(() => {
    pruneExpiredSessions();
  }, 60 * 60 * 1000);

  sessionCleanupTimer.unref();

  return { app, server, wss };
}

// Start server only when executed directly
const isDirectEntry =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') ||
    process.argv[1].endsWith('server.js'));

if (isDirectEntry) {
  const PORT = process.env.DEFAULT_APP_PORT
    ? Number(process.env.DEFAULT_APP_PORT)
    : process.env.PORT && process.env.PORT !== process.env.NGINX_PORT
      ? Number(process.env.PORT)
      : 3000;

  createServer().then(({ server, wss }) => {
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`DeployMind AI running on http://0.0.0.0:${PORT}`);
    });

    const shutdown = () => {
      for (const client of wss.clients) {
        try {
          client.close(1001, 'Server shutting down');
        } catch {
          // Ignore shutdown errors
        }
      }

      server.close(() => {
        closeDatabaseSafely();
        process.exit(0);
      });

      setTimeout(() => {
        closeDatabaseSafely();
        process.exit(0);
      }, 5000).unref();
    };

    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  });
}
