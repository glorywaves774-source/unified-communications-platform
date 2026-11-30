import { defineConfig } from 'vitest/config';
// Load the repository-root .env before any test module creates a DB pool.
export default defineConfig({ test: { setupFiles: ['./src/env.ts'], testTimeout: 20000, fileParallelism: false } });
