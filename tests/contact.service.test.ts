/**
 * tests/contact.service.test.ts
 *
 * Unit-style tests for the contact service (but using a real SQLite DB —
 * "unit" here means testing the service layer in isolation, not mocking the DB).
 *
 * Testing against a real DB is a deliberate choice:
 *   - The algorithm's correctness depends heavily on DB state (transactions,
 *     linked IDs, ordering) — mocks would mask real bugs.
 *   - SQLite is fast enough that a real DB doesn't slow the suite meaningfully.
 *
 * Each test starts with a clean database (see beforeEach) so tests are
 * fully independent and order-insensitive.
 */

import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { resetDatabase, testPrisma } from './helpers/db';

// Point the service at the test DB BEFORE importing it
// (the db.ts helper sets DATABASE_URL before the client is instantiated)
import { identifyContact } from '../src/services/contact.service';

// ─── Shared setup ─────────────────────────────────────────────────────────────

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

// ─── Test Suite ───────────────────────────────────────────────────────────────

describe('identifyContact — new contact', () => {
  it('creates a primary contact when no match exists', async () => {
    const result = await identifyContact({
      email: 'alice@example.com',
      phoneNumber: '111',
    });

    expect(result.contact.primaryContactId).toBeGreaterThan(0);
    expect(result.contact.emails).toEqual(['alice@example.com']);
    expect(result.contact.phoneNumbers).toEqual(['111']);
    expect(result.contact.secondaryContactIds).toEqual([]);

    // Verify the DB row was actually created
    const row = await testPrisma.contact.findFirst({
      where: { email: 'alice@example.com' },
    });
    expect(row).not.toBeNull();
    expect(row!.linkPrecedence).toBe('primary');
    expect(row!.linkedId).toBeNull();
  });

  it('creates a primary with only email (no phone)', async () => {
    const result = await identifyContact({ email: 'bob@example.com' });

    expect(result.contact.emails).toEqual(['bob@example.com']);
    expect(result.contact.phoneNumbers).toEqual([]);
  });

  it('creates a primary with only phoneNumber (no email)', async () => {
    const result = await identifyContact({ phoneNumber: '999' });

    expect(result.contact.phoneNumbers).toEqual(['999']);
    expect(result.contact.emails).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('identifyContact — no new information (step 3)', () => {
  it('returns existing group without creating duplicates when email+phone already match', async () => {
    // Seed an existing contact
    const existing = await testPrisma.contact.create({
      data: {
        email: 'carol@example.com',
        phoneNumber: '222',
        linkPrecedence: 'primary',
        linkedId: null,
      },
    });

    const countBefore = await testPrisma.contact.count();

    const result = await identifyContact({
      email: 'carol@example.com',
      phoneNumber: '222',
    });

    const countAfter = await testPrisma.contact.count();

    // No new row should have been created
    expect(countAfter).toBe(countBefore);
    expect(result.contact.primaryContactId).toBe(existing.id);
    expect(result.contact.emails).toEqual(['carol@example.com']);
    expect(result.contact.phoneNumbers).toEqual(['222']);
    expect(result.contact.secondaryContactIds).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('identifyContact — new secondary creation (step 4)', () => {
  it('creates a secondary when request has one matching field + one new field', async () => {
    // Primary exists with just email
    const primary = await testPrisma.contact.create({
      data: {
        email: 'dave@example.com',
        phoneNumber: null,
        linkPrecedence: 'primary',
        linkedId: null,
      },
    });

    // Request comes in with same email but a new phone number
    const result = await identifyContact({
      email: 'dave@example.com',
      phoneNumber: '333',
    });

    expect(result.contact.primaryContactId).toBe(primary.id);
    expect(result.contact.emails).toContain('dave@example.com');
    expect(result.contact.phoneNumbers).toContain('333');
    expect(result.contact.secondaryContactIds).toHaveLength(1);

    // Verify the secondary was correctly linked
    const secondary = await testPrisma.contact.findFirst({
      where: { phoneNumber: '333' },
    });
    expect(secondary).not.toBeNull();
    expect(secondary!.linkPrecedence).toBe('secondary');
    expect(secondary!.linkedId).toBe(primary.id);
  });

  it('primary email appears first in emails array, secondary after', async () => {
    await testPrisma.contact.create({
      data: {
        email: 'eve@example.com',
        phoneNumber: '444',
        linkPrecedence: 'primary',
        linkedId: null,
      },
    });

    const result = await identifyContact({
      email: 'eve2@example.com',
      phoneNumber: '444',
    });

    // Primary email must be first
    expect(result.contact.emails[0]).toBe('eve@example.com');
    expect(result.contact.emails[1]).toBe('eve2@example.com');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('identifyContact — two-primaries merge (step 5)', () => {
  it('older primary wins; newer primary is demoted to secondary', async () => {
    // Create two separate primaries with a deliberate time gap
    const older = await testPrisma.contact.create({
      data: {
        email: 'frank@example.com',
        phoneNumber: null,
        linkPrecedence: 'primary',
        createdAt: new Date('2024-01-01T00:00:00Z'),
        linkedId: null,
      },
    });

    const newer = await testPrisma.contact.create({
      data: {
        email: null,
        phoneNumber: '555',
        linkPrecedence: 'primary',
        createdAt: new Date('2024-06-01T00:00:00Z'),
        linkedId: null,
      },
    });

    // Request that matches both primaries (different fields)
    const result = await identifyContact({
      email: 'frank@example.com',
      phoneNumber: '555',
    });

    // Older primary should win
    expect(result.contact.primaryContactId).toBe(older.id);
    expect(result.contact.emails).toContain('frank@example.com');
    expect(result.contact.phoneNumbers).toContain('555');

    // Newer primary should now be a secondary
    const demoted = await testPrisma.contact.findUnique({ where: { id: newer.id } });
    expect(demoted!.linkPrecedence).toBe('secondary');
    expect(demoted!.linkedId).toBe(older.id);

    // demoted primary's id should appear in secondaryContactIds
    expect(result.contact.secondaryContactIds).toContain(newer.id);
  });

  it('pre-existing secondaries of demoted primary are relinked to winner', async () => {
    // Older primary group
    const older = await testPrisma.contact.create({
      data: {
        email: 'grace@example.com',
        phoneNumber: null,
        linkPrecedence: 'primary',
        createdAt: new Date('2024-01-01T00:00:00Z'),
        linkedId: null,
      },
    });

    // Newer primary group with its own secondary
    const newer = await testPrisma.contact.create({
      data: {
        email: null,
        phoneNumber: '666',
        linkPrecedence: 'primary',
        createdAt: new Date('2024-06-01T00:00:00Z'),
        linkedId: null,
      },
    });
    const newerSecondary = await testPrisma.contact.create({
      data: {
        email: 'grace2@example.com',
        phoneNumber: null,
        linkPrecedence: 'secondary',
        linkedId: newer.id,
        createdAt: new Date('2024-06-02T00:00:00Z'),
      },
    });

    // Merge-triggering request
    await identifyContact({
      email: 'grace@example.com',
      phoneNumber: '666',
    });

    // newerSecondary must now point to older (the winner), NOT to newer
    const relinked = await testPrisma.contact.findUnique({
      where: { id: newerSecondary.id },
    });
    expect(relinked!.linkedId).toBe(older.id);
    expect(relinked!.linkPrecedence).toBe('secondary');
  });

  it('handles three-way merge (two non-winning primaries demoted)', async () => {
    const p1 = await testPrisma.contact.create({
      data: {
        email: 'henry@example.com',
        phoneNumber: '777',
        linkPrecedence: 'primary',
        createdAt: new Date('2024-01-01T00:00:00Z'),
        linkedId: null,
      },
    });
    const p2 = await testPrisma.contact.create({
      data: {
        email: 'henry2@example.com',
        phoneNumber: null,
        linkPrecedence: 'primary',
        createdAt: new Date('2024-03-01T00:00:00Z'),
        linkedId: null,
      },
    });

    // First merge p1 + p2
    await identifyContact({ email: 'henry@example.com', phoneNumber: null });
    // Now add a third identity that links to p1's group
    await testPrisma.contact.create({
      data: {
        email: 'henry3@example.com',
        phoneNumber: '888',
        linkPrecedence: 'secondary',
        linkedId: p2.id, // intentionally linked to p2 to test relinking
        createdAt: new Date('2024-04-01T00:00:00Z'),
      },
    });

    // Trigger merge with p1 email and p2's secondary phone
    const result = await identifyContact({
      email: 'henry@example.com',
      phoneNumber: '888',
    });

    // p1 should be the winner (oldest)
    expect(result.contact.primaryContactId).toBe(p1.id);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('identifyContact — idempotency', () => {
  it('hitting the endpoint twice with identical payloads does not create duplicate secondaries', async () => {
    // Seed a primary
    await testPrisma.contact.create({
      data: {
        email: 'iris@example.com',
        phoneNumber: null,
        linkPrecedence: 'primary',
        linkedId: null,
      },
    });

    // First call — should create one secondary
    const r1 = await identifyContact({
      email: 'iris@example.com',
      phoneNumber: '999',
    });

    const countAfterFirst = await testPrisma.contact.count();

    // Second call with identical payload — should NOT create another secondary
    const r2 = await identifyContact({
      email: 'iris@example.com',
      phoneNumber: '999',
    });

    const countAfterSecond = await testPrisma.contact.count();

    expect(countAfterSecond).toBe(countAfterFirst); // no new row
    expect(r1.contact.primaryContactId).toBe(r2.contact.primaryContactId);
    expect(r1.contact.secondaryContactIds).toEqual(r2.contact.secondaryContactIds);
  });
});
