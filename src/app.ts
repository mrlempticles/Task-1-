/**
 * src/app.ts
 *
 * Express application factory.
 *
 * Separating the Express app from the HTTP server (server.ts) is a standard
 * pattern that makes the app importable in tests without binding a port.
 * Tests can call `supertest(createApp())` without needing a running server.
 */

import express from 'express';
import { requestLogger } from './middleware/requestLogger';
import { errorHandler } from './middleware/errorHandler';
import { identifyRateLimiter } from './middleware/rateLimiter';
import router from './routes/identify.route';

export function createApp(): express.Express {
  const app = express();

  // ── Middleware ─────────────────────────────────────────────────────────────

  // Parse JSON request bodies.
  // Limit to 1mb (default) to prevent memory exhaustion from huge payloads.
  app.use(express.json());

  // Structured request/response logging (before routes so all requests are logged)
  app.use(requestLogger);

  // ── Rate Limiting ────────────────────────────────────────────────────────────
  // Applied specifically to /identify (not globally) so the /health probe and
  // any future internal routes are unaffected by the per-IP bucket.
  // See src/middleware/rateLimiter.ts for the full threat-model rationale.
  app.use('/identify', identifyRateLimiter);

  // ── Routes ─────────────────────────────────────────────────────────────────
  app.use('/', router);

  // ── 404 Handler ───────────────────────────────────────────────────────────
  // Catch requests to unknown routes and return a JSON 404 (not the default HTML)
  app.use((_req, res) => {
    res.status(404).json({ error: 'Route not found' });
  });

  // ── Global Error Handler ──────────────────────────────────────────────────
  // MUST be registered last — Express identifies error handlers by their
  // 4-argument signature (err, req, res, next)
  app.use(errorHandler);

  return app;
}
