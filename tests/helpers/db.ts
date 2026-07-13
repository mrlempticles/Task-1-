/**
 * tests/helpers/db.ts
 *
 * Test database helpers.
 *
 * Two reset strategies are provided:
 *
 * resetDatabase() — full schema reset via `prisma db push --force-reset`.
 *   Use in test files that DON'T have a live HTTP server sharing the Prisma
 *   connection (e.g. contact.service.test.ts). The external process drops and
 *   recreates tables, which can corrupt the prepared-statement cache of any
 *   open Prisma connection, causing ECONNRESET on the live server.
 *
 * resetData() — fast row-level reset via the live Prisma client.
 *   Deletes all rows and resets the auto-increment counter using the shared
 *   connection. Safe to call while an HTTP server is running. Use this in
 *   identify.integration.test.ts.
 */

import { execSync } from 'child_process';
import path from 'path';
import { PrismaClient } from '@prisma/client';

// Use a dedicated test database so tests never corrupt dev data
const TEST_DB_PATH = path.resolve(process.cwd(), 'test.db');
process.env['DATABASE_URL'] = `file:${TEST_DB_PATH}`;
process.env['NODE_ENV'] = 'test';

// Each test module gets its own client pointing at the test DB.
// Isolated within the test file; the vitest pool config runs files serially.
export const testPrisma = new PrismaClient({
  datasources: { db: { url: `file:${TEST_DB_PATH}` } },
  log: [], // silence SQL noise in test output
});

/**
 * Full schema reset via an external prisma db push process.
 * Drops and recreates all tables — IDs reset to 1.
 *
 * ⚠️  NOT safe to call while a live HTTP server has an open Prisma connection
 * to the same file. Use resetData() in integration tests instead.
 */
export async function resetDatabase(): Promise<void> {
  execSync('npx prisma db push --force-reset --skip-generate', {
    env: { ...process.env, DATABASE_URL: `file:${TEST_DB_PATH}` },
    stdio: 'pipe',
  });
}

/**
 * Fast row-level reset via the live Prisma client.
 * Deletes all Contact rows and resets the SQLite auto-increment counter so
 * IDs start from 1 again in the next test — without dropping any tables.
 *
 * ✅ Safe to call while an HTTP server is running (uses the shared connection,
 * no external process, no DROP TABLE).
 */
export async function resetData(): Promise<void> {
  // Delete all rows (CASCADE not needed — only one table)
  await testPrisma.contact.deleteMany();

  // Reset SQLite's auto-increment counter for the Contact table so each test
  // gets predictable IDs starting from 1.  If sqlite_sequence has no row for
  // Contact yet (e.g. before any insert), this is a no-op — correct behaviour.
  await testPrisma.$executeRawUnsafe(
    `DELETE FROM sqlite_sequence WHERE name = 'Contact'`
  );
}

