import { PrismaClient } from '@prisma/client';

/**
 * One PrismaClient per warm function instance. This only reuses the connection
 * pool across invocations — no application state is kept in memory.
 * DATABASE_URL must be the pooled (PgBouncer) URL with `pgbouncer=true&connection_limit=1`.
 */
const globalForPrisma = globalThis as unknown as { __prisma?: PrismaClient };

export function getDb(): PrismaClient {
  if (!globalForPrisma.__prisma) {
    globalForPrisma.__prisma = new PrismaClient({ log: ['warn', 'error'] });
  }
  return globalForPrisma.__prisma;
}


export type Db = PrismaClient;
