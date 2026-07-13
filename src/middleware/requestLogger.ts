/**
 * src/middleware/requestLogger.ts
 *
 * Structured HTTP request/response logging via pino-http.
 *
 * Why pino over morgan/winston?
 *   - pino serialises logs as JSON by default — critical for log aggregators
 *     (Datadog, CloudWatch, Loki) that parse JSON for faceted search.
 *   - pino is the fastest Node.js logger by throughput (async I/O, avoids
 *     string formatting in the hot path).
 *   - pino-http integrates cleanly with Express without a custom middleware shim.
 *
 * In production, remove `transport` and pipe stdout to your log aggregator.
 * In development, pino-pretty gives human-readable colourised output.
 */

import pinoHttp from 'pino-http';
import pino from 'pino';

const logger = pino(
  process.env.NODE_ENV === 'production'
    ? {}
    : {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname',
          },
        },
      }
);

export const requestLogger = pinoHttp({
  logger,
  // Suppress noisy health-check logs (e.g. from Docker HEALTHCHECK polling)
  autoLogging: {
    ignore: (req) => req.url === '/health',
  },
  // Log request ID if present (useful for distributed tracing)
  customProps: (req) => ({
    requestId: req.headers['x-request-id'] ?? undefined,
  }),
});

// Export the base pino logger for use in other modules (e.g. error handler)
export { logger };
