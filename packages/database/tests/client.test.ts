import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient, DATABASE_VERSION } from '../src/index';

describe('Database Client', () => {
  const directory = mkdtempSync(join(tmpdir(), 'invoice-db-'));
  const datasourceUrl = 'file:' + join(directory, 'test.db');
  const prisma = new PrismaClient({ datasourceUrl });

  beforeAll(() => {
    writeFileSync(join(directory, 'test.db'), '');
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma'),
        'db',
        'push',
        '--skip-generate',
        '--schema=prisma/schema-client.prisma',
      ],
      {
        env: { ...process.env, DATABASE_URL: datasourceUrl },
      }
    );
  }, 30000);

  afterAll(async () => {
    await prisma.$disconnect();
    rmSync(directory, { recursive: true, force: true });
  });

  it('should export version constant', () => {
    expect(DATABASE_VERSION).toBe('0.1.0');
  });

  it('should be able to query the database', async () => {
    expect(await prisma.customer.count()).toBe(0);
  });

  it('should be able to create and retrieve a customer', async () => {
    const customer = await prisma.customer.create({
      data: {
        type: 'CUSTOMER',
        companyName: 'Test Company',
        country: 'DE',
      },
    });

    expect(customer).toBeDefined();
    expect(customer.id).toBeDefined();
    expect(customer.companyName).toBe('Test Company');

    const retrieved = await prisma.customer.findUnique({
      where: { id: customer.id },
    });

    expect(retrieved).toBeDefined();
    expect(retrieved?.id).toBe(customer.id);

    // Cleanup
    await prisma.customer.delete({
      where: { id: customer.id },
    });
  });
});
