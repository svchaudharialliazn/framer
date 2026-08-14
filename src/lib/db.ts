import { PrismaClient } from '@prisma/client';

// Next.js dev mode hot-reloads route modules on every file save, which would
// normally re-run `new PrismaClient()` each time and quickly exhaust the
// Postgres connection pool. To avoid that, we stash the client on the
// Node.js global object (which survives module hot-reload, unlike a
// module-local variable) and reuse it across reloads. In production each
// server process only ever instantiates one client anyway, so this is a
// no-op there beyond the initial assignment.
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma: PrismaClient = globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
