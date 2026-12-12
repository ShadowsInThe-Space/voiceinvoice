import { PrismaClient } from '@/generated/prisma';

// Next reloads route modules in development. Keep one local SQLite client per process.
const runtime = globalThis as typeof globalThis & { voiceInvoicePrisma?: PrismaClient };
export const prisma = runtime.voiceInvoicePrisma ?? new PrismaClient();
if (process.env.NODE_ENV !== 'production') runtime.voiceInvoicePrisma = prisma;
