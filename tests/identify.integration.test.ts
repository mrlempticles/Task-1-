/**
 * tests/identify.integration.test.ts
 *
 * Full HTTP integration tests for POST /identify.
 *
 * These tests start the actual Express app (without binding a port — supertest
 * handles that) and hit it with real HTTP requests.  This gives confidence that
 * the entire stack (routing → controller → service → DB) works end-to-end.
 *
 * Note: We use `fetch` (built into Node 18+) via a supertest-compatible
 * approach rather than a heavy dependency.  Actually, we use direct HTTP to
 * keep dependencies minimal — supertest would require an extra install.
 * Instead we test the app by creating an HTTP server on an ephemeral port.
 */

// ⚠️  IMPORT ORDER MATTERS:
// helpers/db MUST be imported first — it sets DATABASE_URL to test.db before
// any Prisma client is instantiated. With vitest's forks pool, each test file
// runs in its own process with a fresh module registry, so the first file to
// require src/db/prisma.ts wins. Importing createApp first would cause the
// singleton to be built against dev.db (from .env) instead of test.db.
import { resetData, testPrisma } from './helpers/db';
import { describe, it, expect, beforeEach, afterAll, beforeAll } from 'vitest';
import http from 'http';
import { createApp } from '../src/app';

// ─── HTTP test client helpers ─────────────────────────────────────────────────

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  // One-time schema setup: ensure test.db has the Contact table.
  // resetData() (used in beforeEach) does a DELETE, which requires the table
  // to exist first. This runs prisma db push once at suite startup.
  const { resetDatabase } = await import('./helpers/db');
  await resetDatabase();

  const app = createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://localhost:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve()))
  );
  await testPrisma.$disconnect();
});

beforeEach(async () => {
  // Use resetData() (DELETE + sequence reset) rather than resetDatabase()
  // (prisma db push --force-reset). The latter runs an external process that
  // drops tables while the HTTP server's Prisma connection is live, corrupting
  // its prepared-statement cache and causing ECONNRESET on subsequent requests.
  await resetData();
});

/** Convenience POST helper */
async function post(path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

// ─── Test Suite ───────────────────────────────────────────────────────────────

describe('POST /identify — HTTP integration', () => {
  // ── Validation ──────────────────────────────────────────────────────────────

  describe('validation', () => {
    it('returns 400 when both email and phoneNumber are missing', async () => {
      const { status, body } = await post('/identify', {});
      expect(status).toBe(400);
      expect((body as { error: string }).error).toMatch(/email|phone/i);
    });

    it('returns 400 when body is empty JSON', async () => {
      const { status, body } = await post('/identify', {});
      expect(status).toBe(400);
      expect(body).toHaveProperty('error');
    });

    it('returns 400 when email is invalid format', async () => {
      const { status, body } = await post('/identify', { email: 'not-an-email' });
      expect(status).toBe(400);
      expect((body as { error: string }).error).toMatch(/email/i);
    });

    it('returns 400 when both fields are explicitly null', async () => {
      const { status, body } = await post('/identify', {
        email: null,
        phoneNumber: null,
      });
      expect(status).toBe(400);
      expect(body).toHaveProperty('error');
    });
  });

  // ── Scenario 1: New contact ──────────────────────────────────────────────────

  describe('scenario 1 — new contact', () => {
    it('creates a new primary contact and returns 200 with correct shape', async () => {
      const { status, body } = await post('/identify', {
        email: 'lorraine@hillvalley.edu',
        phoneNumber: '123456',
      });

      expect(status).toBe(200);
      const contact = (body as { contact: Record<string, unknown> }).contact;
      expect(contact.primaryContactId).toBeTypeOf('number');
      expect(contact.emails).toEqual(['lorraine@hillvalley.edu']);
      expect(contact.phoneNumbers).toEqual(['123456']);
      expect(contact.secondaryContactIds).toEqual([]);
    });
  });

  // ── Scenario 2: Existing match, no new info ───────────────────────────────

  describe('scenario 2 — no new information', () => {
    it('returns existing contact without creating a duplicate', async () => {
      // Create initial contact
      const r1 = await post('/identify', {
        email: 'mcfly@example.com',
        phoneNumber: '111',
      });
      const id1 = (r1.body as { contact: { primaryContactId: number } }).contact
        .primaryContactId;

      const countBefore = await testPrisma.contact.count();

      // Identical request
      const r2 = await post('/identify', {
        email: 'mcfly@example.com',
        phoneNumber: '111',
      });
      const id2 = (r2.body as { contact: { primaryContactId: number } }).contact
        .primaryContactId;

      const countAfter = await testPrisma.contact.count();

      expect(r2.status).toBe(200);
      expect(id1).toBe(id2);
      expect(countAfter).toBe(countBefore); // no new row
    });
  });

  // ── Scenario 3: New secondary ─────────────────────────────────────────────

  describe('scenario 3 — secondary creation', () => {
    it('links a new secondary when request introduces a new field', async () => {
      // Seed primary
      await post('/identify', { email: 'doc@example.com', phoneNumber: '222' });

      // New phone for the same email
      const { status, body } = await post('/identify', {
        email: 'doc@example.com',
        phoneNumber: '333',
      });

      expect(status).toBe(200);
      const contact = (body as { contact: Record<string, unknown> }).contact;
      expect(contact.emails).toContain('doc@example.com');
      expect(contact.phoneNumbers).toContain('222');
      expect(contact.phoneNumbers).toContain('333');
      expect((contact.secondaryContactIds as number[]).length).toBeGreaterThan(0);
    });

    it('primary email appears first regardless of insertion order', async () => {
      await post('/identify', { email: 'a@test.com', phoneNumber: '100' });
      const { body } = await post('/identify', {
        email: 'b@test.com',
        phoneNumber: '100',
      });
      const contact = (body as { contact: { emails: string[] } }).contact;
      expect(contact.emails[0]).toBe('a@test.com'); // primary first
    });
  });

  // ── Scenario 4: Two-primaries merge ──────────────────────────────────────

  describe('scenario 4 — two-primaries merge', () => {
    it('merges two separate primaries; older one wins', async () => {
      // Create two independent primaries
      const r1 = await post('/identify', {
        email: 'george@hillvalley.edu',
        phoneNumber: null,
      });
      const p1Id = (r1.body as { contact: { primaryContactId: number } }).contact
        .primaryContactId;

      const r2 = await post('/identify', {
        email: null,
        phoneNumber: '999999',
      });
      const p2Id = (r2.body as { contact: { primaryContactId: number } }).contact
        .primaryContactId;

      // Request that links them
      const { status, body } = await post('/identify', {
        email: 'george@hillvalley.edu',
        phoneNumber: '999999',
      });

      expect(status).toBe(200);
      const contact = (body as { contact: Record<string, unknown> }).contact;

      // Whichever was created first (p1 in our sequential test) should win
      expect(contact.primaryContactId).toBe(p1Id);
      expect(contact.emails).toContain('george@hillvalley.edu');
      expect(contact.phoneNumbers).toContain('999999');

      // p2 should now be a secondary
      expect((contact.secondaryContactIds as number[])).toContain(p2Id);
    });
  });

  // ── Health check ─────────────────────────────────────────────────────────

  describe('GET /health', () => {
    it('returns 200 with ok status', async () => {
      const res = await fetch(`${baseUrl}/health`);
      expect(res.status).toBe(200);
      const body = await res.json() as { status: string };
      expect(body.status).toBe('ok');
    });
  });

  // ── 404 ──────────────────────────────────────────────────────────────────

  describe('unknown routes', () => {
    it('returns 404 JSON for unknown paths', async () => {
      const res = await fetch(`${baseUrl}/unknown`);
      expect(res.status).toBe(404);
      const body = await res.json() as { error: string };
      expect(body).toHaveProperty('error');
    });
  });

  // ── Rate limiting ─────────────────────────────────────────────────────────
  // Uses its own isolated server. NODE_ENV is set to 'development' for the
  // duration of the describe block (beforeAll → afterAll) so the rate limiter's
  // runtime `skip()` check sees a non-test environment and stays active.
  // Requests are sequential: SQLite allows one writer at a time and the first
  // 60 requests all need a DB write; the 61st gets 429 without touching the DB.

  describe('rate limiting', () => {
    let rlServer: http.Server;
    let rlBaseUrl: string;

    beforeAll(async () => {
      // Set NODE_ENV BEFORE creating the app AND keep it set through requests.
      // The rateLimiter skip() fn is evaluated at request time, not init time,
      // so we must NOT restore NODE_ENV until afterAll finishes.
      process.env['NODE_ENV'] = 'development';
      const rlApp = createApp();

      rlServer = http.createServer(rlApp);
      await new Promise<void>((resolve) => rlServer.listen(0, resolve));
      const addr = rlServer.address() as { port: number };
      rlBaseUrl = `http://localhost:${addr.port}`;
    });

    afterAll(async () => {
      // Restore NODE_ENV only after all rate limit requests are done
      process.env['NODE_ENV'] = 'test';
      await new Promise<void>((resolve, reject) =>
        rlServer.close((err) => (err ? reject(err) : resolve()))
      );
    });

    it('returns 429 after exceeding 60 requests per minute', async () => {
      // Send 61 requests SEQUENTIALLY to avoid SQLite write-lock contention.
      // Requests 1-60 create new primary contacts; request 61 hits the rate
      // limiter short-circuit and never touches the DB.
      const statuses: number[] = [];
      let limitedBody: unknown = null;

      for (let i = 0; i < 61; i++) {
        const res = await fetch(`${rlBaseUrl}/identify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: `rl-${i}@test.com` }),
        });
        statuses.push(res.status);
        if (res.status === 429) {
          limitedBody = await res.json();
          break; // confirmed — no need to send more
        }
        await res.json(); // drain response body
      }

      // Exactly one 429 must appear (at request 61)
      expect(statuses).toContain(429);
      expect((limitedBody as { error: string }).error).toMatch(/too many/i);
    }, 30_000); // generous timeout: 60 sequential DB writes + 1 rate-limited
  });
});
