import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const shared = { environment: 'node' as const, testTimeout: 60_000, hookTimeout: 90_000 };

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '') } },
  test: {
    // Every worker holds an in-process Postgres of about 500 MB.
    maxWorkers: 4,
    projects: [
      { extends: true, test: { ...shared, name: 'unit', include: ['tests/*.test.ts'] } },
      { extends: true, test: { ...shared, name: 'http', include: ['tests/http/*.test.ts'], globalSetup: ['tests/http/server.ts'] } },
      { extends: true, test: { ...shared, name: 'sweep', include: ['tests/sweep/*.test.ts'] } },
    ],
  },
});
