/**
 * src/db/prisma.ts
 *
 * Singleton Prisma client.
 *
 * Why singleton?  Prisma manages its own connection pool internally.
 * Instantiating multiple PrismaClient instances in the same process
 * opens redundant pool connections and can exhaust the DB's connection limit.
 * Using a module-level singleton ensures the entire process shares one pool.
 *
 * The `log` configuration surfaces slow queries in development so performance
 * regressions are visible during local development without additional tooling.
 */

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient({
  log:
    process.env.NODE_ENV === 'production'
      ? ['error']              // only errors in production — keeps logs clean
      : ['query', 'warn', 'error'], // full SQL + warnings in dev/test
});

export default prisma;
