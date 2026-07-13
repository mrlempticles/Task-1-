# Identity Reconciliation Service

A production-quality microservice that consolidates customer identity across multiple touchpoints. When a customer interacts via different email addresses or phone numbers, the service links those contacts into a single identity graph and returns a unified view.

## What it does

When you call `POST /identify` with an email and/or phone number, the service:

1. **Finds** all existing contacts matching either field.
2. **Creates** a new primary contact if none exist.
3. **Returns** the existing group if no new information is provided.
4. **Links** a new secondary contact if the request introduces a new email or phone.
5. **Merges** two previously separate identity groups if the request proves they belong to the same person — keeping the oldest record as the canonical primary.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Runtime | Node.js 20 + TypeScript |
| Framework | Express.js |
| ORM | Prisma |
| Database (local) | SQLite |
| Validation | Zod |
| Logging | Pino |
| Testing | Vitest |

> **Production Note:** Switching from SQLite to PostgreSQL is a one-line change in `prisma/schema.prisma` — change `provider = "sqlite"` to `provider = "postgresql"` and update `DATABASE_URL` in your environment. All queries, migrations, and application code remain identical.

---

## Local Setup

### Prerequisites

- Node.js ≥ 20
- npm ≥ 9

### Install & Run

```bash
# 1. Clone and enter the directory
git clone <repo-url>
cd identity-reconciliation

# 2. Install dependencies
npm install

# 3. Copy and configure environment
cp .env.example .env
# Edit .env if needed (defaults work out of the box for local SQLite)

# 4. Create the database and run migrations
npx prisma migrate dev --name init

# 5. Start the development server (hot-reload)
npm run dev
```

The server will be available at **http://localhost:3000**.

---

## Running Tests

```bash
npm test
```

Tests use a separate `test.db` file and reset the schema before each test — they never touch your development database.

---

## Running via Docker

```bash
# Build and start
docker-compose up --build

# Run in background
docker-compose up -d --build

# Stop
docker-compose down

# Stop and remove data volume
docker-compose down -v
```

The service will be available at **http://localhost:3000**.

---

## API Reference

### `POST /identify`

Identify and reconcile a contact.

**Request Body** (at least one field required):

```json
{
  "email": "user@example.com",
  "phoneNumber": "123456"
}
```

**Response 200:**

```json
{
  "contact": {
    "primaryContactId": 1,
    "emails": ["primary@example.com", "secondary@example.com"],
    "phoneNumbers": ["123456", "999999"],
    "secondaryContactIds": [2, 3]
  }
}
```

**Response 400 (validation failure):**

```json
{ "error": "At least one of email or phoneNumber must be provided" }
```

### `GET /health`

Liveness probe for Docker and load balancers.

```json
{ "status": "ok", "timestamp": "2024-01-01T00:00:00.000Z" }
```

---

## Example curl Commands

### Scenario 1 — New contact (creates a primary)

```bash
curl -s -X POST http://localhost:3000/identify \
  -H "Content-Type: application/json" \
  -d '{"email": "lorraine@hillvalley.edu", "phoneNumber": "123456"}' | jq
```

Expected response:
```json
{
  "contact": {
    "primaryContactId": 1,
    "emails": ["lorraine@hillvalley.edu"],
    "phoneNumbers": ["123456"],
    "secondaryContactIds": []
  }
}
```

---

### Scenario 2 — Same email + phone (no new info, no duplicate created)

```bash
curl -s -X POST http://localhost:3000/identify \
  -H "Content-Type: application/json" \
  -d '{"email": "lorraine@hillvalley.edu", "phoneNumber": "123456"}' | jq
```

Returns the same response as above — no new DB rows.

---

### Scenario 3 — New phone for existing email (creates secondary)

```bash
curl -s -X POST http://localhost:3000/identify \
  -H "Content-Type: application/json" \
  -d '{"email": "lorraine@hillvalley.edu", "phoneNumber": "999999"}' | jq
```

Expected response:
```json
{
  "contact": {
    "primaryContactId": 1,
    "emails": ["lorraine@hillvalley.edu"],
    "phoneNumbers": ["123456", "999999"],
    "secondaryContactIds": [2]
  }
}
```

---

### Scenario 4 — Merge two separate identities

First, create a second independent contact:

```bash
# Create second primary (phone only)
curl -s -X POST http://localhost:3000/identify \
  -H "Content-Type: application/json" \
  -d '{"email": null, "phoneNumber": "777777"}' | jq
```

Then trigger the merge:

```bash
# This request matches BOTH primaries — triggers merge
curl -s -X POST http://localhost:3000/identify \
  -H "Content-Type: application/json" \
  -d '{"email": "lorraine@hillvalley.edu", "phoneNumber": "777777"}' | jq
```

Expected: older primary wins, newer becomes secondary.

---

### Scenario 5 — Validation failure

```bash
curl -s -X POST http://localhost:3000/identify \
  -H "Content-Type: application/json" \
  -d '{}' | jq
```

Expected:
```json
{ "error": "At least one of email or phoneNumber must be provided" }
```

---

## Switching to PostgreSQL (Production)

1. Change `prisma/schema.prisma`:
   ```diff
   datasource db {
   -  provider = "sqlite"
   +  provider = "postgresql"
      url      = env("DATABASE_URL")
   }
   ```

2. Update `DATABASE_URL` in your environment:
   ```
   DATABASE_URL="postgresql://user:password@host:5432/identity_db?schema=public"
   ```

3. Run migrations:
   ```bash
   npx prisma migrate deploy
   ```

No application code changes required.
