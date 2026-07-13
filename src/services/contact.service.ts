/**
 * src/services/contact.service.ts
 *
 * All business logic for identity reconciliation lives here.
 * The controller is intentionally thin — it only handles HTTP concerns.
 *
 * ─── Algorithm Overview ───────────────────────────────────────────────────────
 *
 * Given { email?, phoneNumber? } from the request:
 *
 * 1. Find all active (non-deleted) contacts matching either field.
 * 2. No matches → create a new primary contact and return it.
 * 3. Matches found, no new info → resolve and return the existing group.
 * 4. Matches found, new info → create a secondary contact linked to the group's primary.
 * 5. Two separate primary groups revealed → merge them (older primary wins),
 *    relink all secondaries, then resolve and return the merged group.
 *
 * All mutations (steps 2–5) run inside a single Prisma $transaction to prevent
 * race conditions when concurrent requests hit the same identity simultaneously.
 *
 * ─── Why "oldest primary wins" in the merge step? ────────────────────────────
 *
 * Oldest-wins is the least-surprise choice: the first record created for a
 * person is the canonical identity anchor. Reversing it later would invalidate
 * any external system that already stored the primary ID as a foreign key.
 */

import prisma from '../db/prisma';
import type { IdentifyInput, IdentifyResponse } from '../types/index';
import type { Contact } from '@prisma/client';

// ─── Public Entry Point ───────────────────────────────────────────────────────

/**
 * Identify and reconcile a contact.
 * Wraps everything in a transaction so concurrent identical requests don't
 * create duplicate secondaries (idempotency).
 */
export async function identifyContact(
  input: IdentifyInput
): Promise<IdentifyResponse> {
  return prisma.$transaction(async (tx) => {
    // ── Step 1: Find all matching active contacts ─────────────────────────────
    const matches = await findMatchingContacts(tx, input);

    // ── Step 2: No matches — brand new identity ───────────────────────────────
    if (matches.length === 0) {
      const newPrimary = await tx.contact.create({
        data: {
          email: input.email ?? null,
          phoneNumber: input.phoneNumber ?? null,
          linkPrecedence: 'primary',
          linkedId: null,
        },
      });
      return buildResponse(newPrimary, []);
    }

    // ── Resolve the full identity groups for all matched contacts ─────────────
    //
    // Each matched contact belongs to a "group" identified by a primary contact.
    // We collect all unique primary IDs so we can load complete groups.
    const primaryIds = await resolvePrimaryIds(tx, matches);

    if (primaryIds.size === 1) {
      // ── Steps 3 & 4: Single group ─────────────────────────────────────────
      const primaryId = [...primaryIds][0];

      // Load the full group (primary + all its secondaries)
      const allInGroup = await loadGroup(tx, primaryId);
      const primary = allInGroup.find((c) => c.id === primaryId)!;
      const secondaries = allInGroup.filter((c) => c.id !== primaryId);

      // Check whether the request carries any new information
      const hasNewEmail =
        input.email != null &&
        !allInGroup.some(
          (c) => c.email != null && c.email === input.email
        );
      const hasNewPhone =
        input.phoneNumber != null &&
        !allInGroup.some((c) => c.phoneNumber === input.phoneNumber);

      if (!hasNewEmail && !hasNewPhone) {
        // Step 3: No new info — return existing group without creating anything
        return buildResponse(primary, secondaries);
      }

      // Step 4: New info — create a secondary linked to this primary
      const newSecondary = await tx.contact.create({
        data: {
          email: input.email ?? null,
          phoneNumber: input.phoneNumber ?? null,
          linkPrecedence: 'secondary',
          linkedId: primaryId,
        },
      });
      return buildResponse(primary, [...secondaries, newSecondary]);
    }

    // ── Step 5: Two separate primary groups — merge them ─────────────────────
    //
    // The request has proven that two previously distinct identities belong to
    // the same person. We keep the oldest primary and demote the newer one.

    // Load ALL contacts across ALL matched groups
    const allGroups = await Promise.all(
      [...primaryIds].map((pid) => loadGroup(tx, pid))
    );
    const allContacts = allGroups.flat();

    // Find the oldest primary (by createdAt)
    const primaries = allContacts.filter((c) => c.linkPrecedence === 'primary');
    primaries.sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
    );
    const winnerPrimary = primaries[0];
    const demotedPrimaries = primaries.slice(1); // every other primary gets demoted

    // Demote the non-winning primaries to secondary
    await Promise.all(
      demotedPrimaries.map((p) =>
        tx.contact.update({
          where: { id: p.id },
          data: {
            linkPrecedence: 'secondary',
            linkedId: winnerPrimary.id,
          },
        })
      )
    );

    // Re-link any secondaries that were pointing to a now-demoted primary
    // so they point directly to the winner (no secondary→secondary chains).
    const demotedIds = new Set(demotedPrimaries.map((p) => p.id));
    const orphanedSecondaries = allContacts.filter(
      (c) =>
        c.linkPrecedence === 'secondary' &&
        c.linkedId != null &&
        demotedIds.has(c.linkedId)
    );
    if (orphanedSecondaries.length > 0) {
      await tx.contact.updateMany({
        where: { id: { in: orphanedSecondaries.map((c) => c.id) } },
        data: { linkedId: winnerPrimary.id },
      });
    }

    // Check whether the merge request itself carries new info
    const allEmailsAfterMerge = allContacts
      .map((c) => c.email)
      .filter((e): e is string => e != null);
    const allPhonesAfterMerge = allContacts
      .map((c) => c.phoneNumber)
      .filter((p): p is string => p != null);

    const hasNewEmail =
      input.email != null &&
      !allEmailsAfterMerge.includes(input.email);
    const hasNewPhone =
      input.phoneNumber != null &&
      !allPhonesAfterMerge.includes(input.phoneNumber);

    if (hasNewEmail || hasNewPhone) {
      // The merge request itself introduces a net-new email or phone
      await tx.contact.create({
        data: {
          email: input.email ?? null,
          phoneNumber: input.phoneNumber ?? null,
          linkPrecedence: 'secondary',
          linkedId: winnerPrimary.id,
        },
      });
    }

    // Reload the final merged group to build a clean response
    const finalGroup = await loadGroup(tx, winnerPrimary.id);
    const finalPrimary = finalGroup.find((c) => c.id === winnerPrimary.id)!;
    const finalSecondaries = finalGroup.filter((c) => c.id !== winnerPrimary.id);

    return buildResponse(finalPrimary, finalSecondaries);
  });
}

// ─── Private Helpers ──────────────────────────────────────────────────────────

/** Any Prisma client that can be a full client or a transaction client. */
type TxClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Find all active contacts where email OR phoneNumber matches the input.
 * Soft-deleted rows (deletedAt IS NOT NULL) are intentionally excluded.
 */
async function findMatchingContacts(
  tx: TxClient,
  input: IdentifyInput
): Promise<Contact[]> {
  const conditions: object[] = [];

  if (input.email) {
    // SQLite does not support mode:'insensitive' — Prisma only supports that
    // on PostgreSQL with a citext column or case-insensitive collation.
    // For SQLite (local dev), we match exactly on the trimmed value (Zod trims it).
    // On PostgreSQL in production, add `mode: 'insensitive'` here for robustness.
    conditions.push({ email: input.email });
  }
  if (input.phoneNumber) {
    conditions.push({ phoneNumber: input.phoneNumber });
  }

  if (conditions.length === 0) return [];

  return tx.contact.findMany({
    where: {
      OR: conditions,
      deletedAt: null, // only active contacts
    },
  });
}

/**
 * Given a list of matched contacts, resolve to the set of primary contact IDs.
 *
 * A contact is either:
 *   - Already a primary (linkedId is null)
 *   - A secondary pointing to a primary (linkedId is the primary's id)
 *
 * We return a Set so callers can tell how many distinct primary groups were hit.
 */
async function resolvePrimaryIds(
  tx: TxClient,
  contacts: Contact[]
): Promise<Set<number>> {
  const primaryIds = new Set<number>();

  for (const c of contacts) {
    if (c.linkPrecedence === 'primary') {
      primaryIds.add(c.id);
    } else if (c.linkedId != null) {
      primaryIds.add(c.linkedId);
    }
  }

  // Sanity check: if any resolved primary ID points to a contact that is
  // actually still a secondary (chained), walk up one more level.
  // This handles an edge case where a previous merge left a dangling chain.
  const primaries = await tx.contact.findMany({
    where: { id: { in: [...primaryIds] } },
  });
  for (const p of primaries) {
    if (p.linkPrecedence === 'secondary' && p.linkedId != null) {
      primaryIds.delete(p.id);
      primaryIds.add(p.linkedId);
    }
  }

  return primaryIds;
}

/**
 * Load all contacts in a group: the primary plus every secondary that directly
 * links to it (linkedId = primaryId).
 */
async function loadGroup(tx: TxClient, primaryId: number): Promise<Contact[]> {
  return tx.contact.findMany({
    where: {
      OR: [
        { id: primaryId },
        { linkedId: primaryId },
      ],
      deletedAt: null,
    },
    orderBy: { createdAt: 'asc' },
  });
}

/**
 * Build the standardised API response from a resolved primary + secondaries.
 *
 * Ordering rule (from spec):
 *   - The primary contact's own email/phone must appear FIRST.
 *   - Followed by secondaries in createdAt ascending order.
 *   - Duplicates and nulls are removed.
 */
function buildResponse(
  primary: Contact,
  secondaries: Contact[]
): IdentifyResponse {
  // Sort secondaries by createdAt ascending (loadGroup already does this,
  // but sort again here for safety in case helpers are used differently later)
  const sortedSecondaries = [...secondaries].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  );

  // Collect emails: primary first, then secondaries; dedupe; drop nulls
  const emails: string[] = [];
  if (primary.email) emails.push(primary.email);
  for (const s of sortedSecondaries) {
    if (s.email && !emails.includes(s.email)) emails.push(s.email);
  }

  // Collect phone numbers: same ordering and dedup logic
  const phoneNumbers: string[] = [];
  if (primary.phoneNumber) phoneNumbers.push(primary.phoneNumber);
  for (const s of sortedSecondaries) {
    if (s.phoneNumber && !phoneNumbers.includes(s.phoneNumber))
      phoneNumbers.push(s.phoneNumber);
  }

  return {
    contact: {
      primaryContactId: primary.id,
      emails,
      phoneNumbers,
      secondaryContactIds: sortedSecondaries.map((s) => s.id),
    },
  };
}
