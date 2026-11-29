import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Prepares the test database; needs `docker compose up -d`.
    globalSetup: ['tests/globalSetup.ts'],
    // Password hashing is deliberately slow.
    testTimeout: 20_000,
  },
});
