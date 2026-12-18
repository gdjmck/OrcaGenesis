import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@orca-genesis/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@orca-genesis/domain': path.resolve(__dirname, 'packages/domain/src/index.ts'),
      '@orca-genesis/database': path.resolve(__dirname, 'packages/database/src/index.ts'),
      '@orca-genesis/genome': path.resolve(__dirname, 'packages/genome/src/index.ts'),
      '@orca-genesis/sandbox': path.resolve(__dirname, 'packages/sandbox/src/index.ts'),
      '@orca-genesis/runtime': path.resolve(__dirname, 'packages/runtime/src/index.ts'),
      '@orca-genesis/observability': path.resolve(__dirname, 'packages/observability/src/index.ts'),
      '@orca-genesis/evaluation': path.resolve(__dirname, 'packages/evaluation/src/index.ts'),
      '@orca-genesis/orchestration': path.resolve(__dirname, 'packages/orchestration/src/index.ts'),
      '@orca-genesis/evolution': path.resolve(__dirname, 'packages/evolution/src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'apps/api/src/**/*.test.ts', 'tests/**/*.test.ts'],
    testTimeout: 30000,
  },
});
