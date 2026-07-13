/**
 * src/middleware/errorHandler.ts
 *
 * Global Express error-handling middleware.
 *
 * Express identifies error handlers by their 4-parameter signature (err, req, res, next).
 * This middleware MUST be registered LAST in app.ts so it catches errors from all routes.
 *
 * Design principles:
 *   - NEVER leak internal error details (stack traces, DB errors) to the client.
 *   - Always log the full error server-side so engineers can debug.
 *   - Return consistent { "error": "..." } JSON so clients have a predictable shape.
 */

import type { Request, Response, NextFunction } from 'express';
import { logger } from './requestLogger';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  // next is required in Express error handler signatures even if unused
  _next: NextFunction
): void {
  // Log the full error with context — engineers need this to debug
  logger.error(
    {
      err,
      method: req.method,
      path: req.path,
      body: req.body, // safe because we own this service; redact in multi-tenant systems
    },
    'Unhandled error processing request'
  );

  // Respond with a safe, generic message.
  // In a multi-tenant system you'd also include a correlation/trace ID here
  // so support can look up the log entry without the client knowing internals.
  res.status(500).json({ error: 'Something went wrong' });
}
