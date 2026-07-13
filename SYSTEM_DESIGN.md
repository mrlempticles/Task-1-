# System Design — Identity Reconciliation Service

## Overview

This document explains the technical decisions behind the service: why the schema looks the way it does, how the merge algorithm works, how concurrency is handled, and what a production-scale deployment would add.

---

## Schema Design

### The `Contact` Model

```
Contact {
  id             Int       PK, auto-increment
  phoneNumber    String?   nullable — a contact might only have email
  email          String?   nullable — a contact might only have phone
  linkedId       Int?      null for primaries; FK to primary id for secondaries
  linkPrecedence String    "primary" | "secondary"
  createdAt      DateTime  immutable creation timestamp — used for merge ordering
  updatedAt      DateTime  auto-updated on every write
  deletedAt      DateTime? null = active; non-null = soft-deleted
}
```

### Why self-referential instead of a separate `Identity` table?

An alternative design would have a separate `Identity` (or `Group`) table with a one-to-many relationship to `Contact`. The self-referential approach was chosen because:

- **Simplicity**: One table, one join pattern (`WHERE linkedId = primaryId OR id = primaryId`). No extra join for the common read path.
- **Direct FK semantics**: `linkedId` points unambiguously to the canonical primary. You can always find the root in O(1) — no tree traversal needed because we enforce no secondary→secondary chains.
- **Schema stability**: Adding a group table would require a migration that touches every existing contact row. The self-referential model can evolve without mass data migrations.

### Why no `ENUM` for `linkPrecedence`?

SQLite doesn't support native ENUM types. Using `String` with application-level enforcement (Zod, TypeScript union type) keeps the schema provider-agnostic. On PostgreSQL, you could add a check constraint or migrate to an enum later without changing the Prisma schema.

### Indexes

```prisma
@@index([email])
@@index([phoneNumber])
@@index([linkedId])
```

- **`email` and `phoneNumber`**: Every `/identify` request performs a `WHERE email = ? OR phoneNumber = ?` lookup. Without indexes, this is a full table scan — O(n) for every request. With indexes, it's O(log n).
- **`linkedId`**: Used when loading all secondaries for a primary (`WHERE linkedId = primaryId`). Without this index, resolving a large identity group is O(n).

At scale (millions of rows), these three indexes are the difference between sub-millisecond and multi-second response times.

---

## Merge Algorithm: Why Oldest-Primary-Wins

When a request reveals that two previously separate primary contacts belong to the same person, we must choose one to keep as the canonical primary.

**"Oldest wins"** (lowest `createdAt`) is the correct strategy because:

1. **External reference stability**: Any system that stored the primary contact ID as a foreign key (CRM, billing, analytics) created that reference when the first identity was created. Demoting the oldest primary would invalidate every downstream reference.

2. **Least-surprise for the identity graph**: The oldest contact is the "original" identity. Keeping it primary means the system's view of "who this person is" never changes for existing integrations.

3. **Determinism**: In a tie (identical `createdAt`, unlikely but possible with bulk imports), we fall back to lower `id` (natural for auto-increment). No random or undefined behavior.

### What happens during a merge

```
Before merge:
  Primary A (email: a@x.com) ──── Secondary A1 (phone: 111)
  Primary B (phone: 222)     ──── Secondary B1 (email: b@x.com)

Request: { email: "a@x.com", phoneNumber: "222" }
A is older → A wins.

After merge:
  Primary A (email: a@x.com)
    ├─ Secondary A1 (phone: 111)
    ├─ Secondary B  (phone: 222)   ← demoted from primary
    └─ Secondary B1 (email: b@x.com) ← relinked (was → B, now → A)
```

The relink step (updating secondaries of the demoted primary to point directly to the winner) is critical — it prevents secondary→secondary chains, which would require recursive traversal to resolve identity groups.

---

## Transaction / Concurrency Handling

### The problem

Without transactions, two concurrent requests carrying the same email + phone could both:
1. Read: find no matching contacts.
2. Both create a new primary contact.
3. Result: duplicate primaries for the same identity.

### The solution

All writes (steps 2–5 of the algorithm) are wrapped in a single `prisma.$transaction()`:

```typescript
return prisma.$transaction(async (tx) => {
  // All reads and writes use `tx` — isolated from other transactions
});
```

Prisma's SQLite transaction uses serializable isolation by default, meaning:
- Concurrent transactions that touch the same rows are serialized, not interleaved.
- The second transaction sees the committed state of the first.

### What this guarantees

| Scenario | Without Transaction | With Transaction |
|----------|--------------------|--------------------|
| Two requests, same payload | Duplicate primaries | One primary, one secondary (or no secondary if idempotent) |
| Two requests, merge-triggering | Both try to demote different primaries | One merge wins; second sees merged state |
| Partial failure mid-merge | Corrupt half-merged state | Full rollback, no corruption |

### SQLite vs. PostgreSQL concurrency

SQLite serializes all writes at the database level (one writer at a time). This is safe for low-to-moderate concurrency but becomes a bottleneck at scale.

PostgreSQL supports true concurrent transactions with row-level locking, which would allow multiple identity groups to be reconciled simultaneously without blocking each other. At high write throughput, adding `SELECT ... FOR UPDATE` on the primary contacts before the merge step would prevent lost updates.

---

## What We'd Add for Scale

### 1. Database Indexing (already implemented)
The schema includes indexes on `email`, `phoneNumber`, and `linkedId`. These are sufficient for millions of rows.

### 2. PostgreSQL + Connection Pooling (PgBouncer)
- Switch `provider = "postgresql"` in the schema.
- Deploy PgBouncer in transaction-mode pooling between the service and PostgreSQL.
- Prisma's `DATABASE_URL` points at PgBouncer, not Postgres directly.
- This handles 10,000+ concurrent connections from many service replicas without exhausting Postgres's connection limit.

### 3. Read Replicas
Identity group reads (`GET`-equivalent queries in `loadGroup()`) don't need to hit the primary DB. A read replica can serve them with near-zero lag, halving load on the primary for read-heavy workloads.

### 4. Caching Resolved Identity Groups
For every `/identify` request on an already-fully-known contact (no new info), the service does:
1. Two DB reads (find matches + load group)
2. One DB write: none.

With Redis caching:
- Key: `identity:<primaryId>`
- Value: serialised `IdentifyResponse`
- TTL: 60 seconds (or invalidated on any write to the group)

This serves repeat lookups from cache with ~1ms latency vs ~10ms DB round-trip.

### 5. Rate Limiting
The `/identify` endpoint is a target for enumeration attacks (adversaries systematically querying the identity graph). Rate limiting (e.g., 100 req/min per IP) mitigates this. See Phase 2 for implementation with `express-rate-limit`.

### 6. Distributed Tracing
Adding OpenTelemetry instrumentation and propagating `x-request-id` / `traceparent` headers gives end-to-end request visibility across service replicas, invaluable for debugging distributed merge scenarios.

### 7. Soft Delete + Audit Log
The schema already has `deletedAt` for soft deletes. An audit log table recording every merge event (who triggered it, what changed, when) is essential for compliance in identity systems handling PII.
