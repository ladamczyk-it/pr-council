import type { QoqConfig } from '@ladamczyk/qoq-cli';

export default {
  format: {
    sources: ['.'],
  },
  knip: {
    entry: ['src/main.ts', 'src/adapters/repo-mcp.ts', 'test/**/*.ts'],
    project: ['src/**/*.ts', 'test/**/*.ts'],
    ignoreBinaries: ['run'],
    ignoreDependencies: ['@prisma/client', 'ioredis'],
  },
  lint: {
    engine: 'oxlint',
    configs: [
      {
        template: 'qoq-oxlint-ts',
        files: ['src/**/*.ts'],
        ignores: ['**/*.spec.ts'],
        rules: {},
      },
      {
        template: 'qoq-oxlint-ts-jest',
        files: ['src/**/*.spec.ts', 'test/**/*spec.ts'],
        rules: {},
      },
    ],
  },
  justifyDisable: {
    severity: 'error',
  },
} satisfies QoqConfig;
