import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // TypeScript files are imported with .js extensions (ESM convention).
    // Vitest needs to know to also look for .ts when it sees .js imports.
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
  },
  test: {
    // Run tests sequentially — each test file resets the SQLite DB in beforeEach.
    // Parallel execution would cause DB contention on the same file.
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    // Give integration tests (which hit a real DB) a generous timeout
    testTimeout: 15000,
    // Give hooks (schema reset) plenty of time
    hookTimeout: 15000,
  },
});
