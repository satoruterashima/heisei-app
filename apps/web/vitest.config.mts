import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    // Mirrors tsconfig.json's "@/*" path mapping; Vitest (Vite) does not read
    // tsconfig paths on its own without an extra plugin, so it's declared here too.
    alias: { '@': dirname },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // A stuck local workerd must fail the run, not hang it.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    teardownTimeout: 20_000,
    clearMocks: true,
    restoreMocks: true,
  },
});
