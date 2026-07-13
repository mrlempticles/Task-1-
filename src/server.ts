/**
 * src/server.ts
 *
 * HTTP server entry point.
 *
 * Only concern: bind the Express app to a port and handle shutdown gracefully.
 * All application logic is in app.ts and below.
 */

import { createApp } from './app';
import { logger } from './middleware/requestLogger';
import prisma from './db/prisma';

const PORT = parseInt(process.env.PORT ?? '3000', 10);

const app = createApp();

const server = app.listen(PORT, () => {
  logger.info({ port: PORT }, `Identity Reconciliation Service listening`);
});

// ── Graceful Shutdown ──────────────────────────────────────────────────────────
//
// On SIGTERM (Docker stop) or SIGINT (Ctrl-C), we:
//   1. Stop accepting new connections.
//   2. Wait for in-flight requests to finish (server.close()).
//   3. Disconnect Prisma (flushes connection pool).
// This prevents data corruption from abrupt process termination.

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Shutdown signal received — draining connections');

  server.close(async () => {
    await prisma.$disconnect();
    logger.info('Shutdown complete');
    process.exit(0);
  });

  // Force-exit after 10 s if connections don't drain (e.g. a hung request)
  setTimeout(() => {
    logger.warn('Forced shutdown after timeout');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
