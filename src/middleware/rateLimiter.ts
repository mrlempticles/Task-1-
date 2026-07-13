/**
 * src/middleware/rateLimiter.ts
 *
 * Rate limiting for the POST /identify endpoint.
 *
 * ─── Why rate-limit /identify specifically? ──────────────────────────────────
 *
 * The /identify endpoint is a high-value attack surface for two reasons:
 *
 * 1. ENUMERATION: An adversary can systematically probe the identity graph by
 *    calling /identify with known emails or phone numbers and observing which
 *    ones return non-empty secondaryContactIds.  This leaks PII associations
 *    (e.g., "does email X share an identity with phone Y?").
 *
 * 2. GRAPH POISONING: A malicious actor could flood the endpoint with random
 *    combinations of emails and phones, creating millions of spurious secondary
 *    contacts that corrupt the identity graph and degrade query performance.
 *
 * Rate limiting does NOT prevent a sophisticated attacker with many IPs, but it:
 *   - Raises the cost of automated enumeration significantly.
 *   - Protects the database from unintentional thundering-herd load spikes.
 *   - Satisfies basic compliance requirements (OWASP API Security Top 10 #4).
 *
 * ─── Limits chosen ───────────────────────────────────────────────────────────
 *
 * 60 requests / minute per IP is intentionally generous for legitimate use:
 *   - A real user session rarely triggers more than a few /identify calls.
 *   - A legitimate batch import job would use a service-to-service API with
 *     a separate authenticated path (not this public endpoint).
 *
 * For production, replace the in-memory store with a Redis store
 * (e.g. `rate-limit-redis`) so limits are shared across multiple replicas.
 * The in-memory store resets on every process restart, which is fine for a
 * single-instance deployment but would allow limit bypass on pod restarts.
 *
 * ─── Response format ─────────────────────────────────────────────────────────
 *
 * Returns HTTP 429 with the same { "error": "..." } shape as all other errors,
 * keeping the client-facing API surface consistent.
 */

import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

export const identifyRateLimiter = rateLimit({
  // Sliding window: 60 requests per minute per IP
  windowMs: 60 * 1000, // 1 minute in milliseconds
  max: 60,             // max requests per window per IP

  // Respond with our standard error shape (not the library's default HTML)
  message: { error: 'Too many requests — please try again in a minute' },

  // Use the standardised `RateLimit-*` headers (RFC 6585 / IETF draft)
  // instead of the legacy X-RateLimit-* headers, so clients can inspect
  // their remaining quota without screen-scraping proprietary headers.
  standardHeaders: 'draft-7',

  // Disable the deprecated X-RateLimit-* headers to avoid sending redundant
  // information and keep the response header surface minimal.
  legacyHeaders: false,

  // Key each limit by the client's IP address.
  // In production behind a reverse proxy (nginx, ALB), set
  //   app.set('trust proxy', 1)
  // so Express reads the real client IP from X-Forwarded-For instead of the
  // proxy's IP (which would collapse all clients into one rate-limit bucket).
  //
  // ipKeyGenerator normalises IPv6 addresses (e.g. strips the ::ffff: prefix
  // from IPv4-mapped addresses) so that IPv6 clients cannot trivially bypass
  // the limit by switching between mapped and native representations.
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ''),

  // Skip rate limiting for health-check probes (Docker, load balancers).
  // These come from trusted internal infrastructure, not external clients.
  // Also skip in test environment — integration tests share a single server
  // instance and would otherwise exhaust the in-memory IP bucket mid-suite,
  // causing spurious 429s in unrelated test cases.
  skip: (req) =>
    req.path === '/health' || process.env['NODE_ENV'] === 'test',
});
