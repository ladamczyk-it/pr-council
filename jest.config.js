export default {
  testEnvironment: 'node',
  reporters: [
    'default',
    ['@ladamczyk/jest-stderr-digest', { outputFile: 'coverage/stderr-digest.json' }],
  ],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.spec.ts'],
  coverageDirectory: 'coverage',
  moduleFileExtensions: ['ts', 'js', 'json'],
  // The project emits ESM, so specifiers carry a .js extension that jest has to
  // map back onto the .ts source. The '#' entries mirror package.json "imports".
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^#src/(.*)\\.js$': '<rootDir>/src/$1',
    '^#generated/prisma/(.*)\\.js$': '<rootDir>/prisma/client/$1',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  modulePathIgnorePatterns: ['node_modules', '<rootDir>/build'],
  // Nest loads this in the app; specs that import only a DTO need it too.
  setupFiles: ['reflect-metadata'],
  testRegex: '.spec.ts$',
  // shortcut: every spec shares var/test.db, so they run one at a time; give each worker its own file when the suite gets slow.
  maxWorkers: 1,
  transform: {
    '^.+\\.(js|ts)$': ['ts-jest', { useESM: true }],
  },
};
