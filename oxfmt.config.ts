import config from '@ladamczyk/qoq-oxfmt';

export default {
  ...config,
  ignorePatterns: [
    'build',
    'coverage',
    'var',
    'data',
    'plans/specification*.md',
    'tsconfig.json',
    'package-lock.json',
  ],
};
