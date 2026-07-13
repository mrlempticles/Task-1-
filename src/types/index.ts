/**
 * src/types/index.ts
 *
 * Shared TypeScript types for the identity-reconciliation service.
 * Keeping types in one place prevents circular imports and makes the
 * domain model self-documenting for reviewers.
 */

// ─── Domain Types ────────────────────────────────────────────────────────────

/** The two legal values for linkPrecedence stored in the DB. */
export type LinkPrecedence = 'primary' | 'secondary';

/**
 * Shape of a Contact row as returned by Prisma.
 * We re-declare it here (instead of importing PrismaClient's generated type)
 * so application code depends on our domain type, not the ORM implementation.
 */
export interface Contact {
  id: number;
  phoneNumber: string | null;
  email: string | null;
  linkedId: number | null;
  linkPrecedence: LinkPrecedence;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

// ─── Request / Response Types ─────────────────────────────────────────────────

/** Validated input after Zod parses the request body. */
export interface IdentifyInput {
  email?: string | null;
  phoneNumber?: string | null;
}

/** The shape of the `contact` object inside the 200 response. */
export interface IdentifyResponseContact {
  primaryContactId: number;
  emails: string[];         // primary's email first, then secondaries ordered by createdAt
  phoneNumbers: string[];   // same ordering rule
  secondaryContactIds: number[];
}

/** The full 200 response body. */
export interface IdentifyResponse {
  contact: IdentifyResponseContact;
}
