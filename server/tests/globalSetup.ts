import { execFileSync } from 'node:child_process';
import type { TestProject } from 'vitest/node';
import { createPrisma } from '../src/lib/prisma.js';

const DEFAULT_TEST_DATABASE_URL = 'postgresql://ysp:ysp_dev_password@127.0.0.1:5433/yoursmartprint_test';

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabaseUrl: string;
  }
}

/**
 * Brings the test database up to the latest migration and empties it.
 * Needs the docker compose Postgres running (`docker compose up -d`).
 */
export default async function setup(project: TestProject): Promise<void> {
  const url = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  // The tests wipe this database, so refuse anything not clearly a test one.
  if (!new URL(url).pathname.endsWith('_test')) {
    throw new Error('TEST_DATABASE_URL must name a database ending in _test; the tests delete everything in it.');
  }

  try {
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe',
    });
  } catch (err) {
    const output = String((err as { stderr?: Buffer }).stderr ?? err);
    throw new Error(`Could not prepare the test database. Is it running? Try: docker compose up -d\n${output}`);
  }

  const prisma = createPrisma(url);
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
  await prisma.$disconnect();

  project.provide('testDatabaseUrl', url);
}
