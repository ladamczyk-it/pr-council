import { readFileSync } from 'node:fs';

import { parse } from 'yaml';

import { CouncilConfig } from '#src/config/council-config.dto.js';
import { parseAndValidate } from '#src/common/validate-dto.js';

const config = (): CouncilConfig =>
  parse(readFileSync('council.config.yaml', 'utf8')) as CouncilConfig;

describe('CouncilConfig.diff', () => {
  it('accepts the real council.config.yaml and pins its diff block', async () => {
    const result = await parseAndValidate(CouncilConfig, config());

    expect({ ...result.diff }).toStrictEqual({
      ignore_globs: [
        '*.lock',
        '*-lock.json',
        '*-lock.yaml',
        'npm-shrinkwrap.json',
        'go.sum',
        '**/*.min.js',
        '**/dist/**',
        '**/coverage/**',
        '**/*.map',
        '**/*.snap',
      ],
      max_diff_bytes: 120000,
      context_lines: 3,
    });
  });

  it('rejects a config without diff', async () => {
    const plain: Record<string, unknown> = { ...config() };
    delete plain.diff;

    await expect(parseAndValidate(CouncilConfig, plain)).rejects.toThrow('diff');
  });

  it('accepts an empty ignore_globs', async () => {
    const plain = config();
    plain.diff.ignore_globs = [];

    const result = await parseAndValidate(CouncilConfig, plain);

    expect(result.diff.ignore_globs).toStrictEqual([]);
  });

  it('rejects an ignore_globs entry that is an empty string', async () => {
    const plain = config();
    plain.diff.ignore_globs = [''];

    await expect(parseAndValidate(CouncilConfig, plain)).rejects.toThrow('diff.ignore_globs');
  });

  it('rejects a max_diff_bytes of 0', async () => {
    const plain = config();
    plain.diff.max_diff_bytes = 0;

    await expect(parseAndValidate(CouncilConfig, plain)).rejects.toThrow('diff.max_diff_bytes');
  });

  it('rejects a negative context_lines', async () => {
    const plain = config();
    plain.diff.context_lines = -1;

    await expect(parseAndValidate(CouncilConfig, plain)).rejects.toThrow('diff.context_lines');
  });

  it('accepts a context_lines of 0', async () => {
    const plain = config();
    plain.diff.context_lines = 0;

    const result = await parseAndValidate(CouncilConfig, plain);

    expect(result.diff.context_lines).toBe(0);
  });
});

describe('CouncilConfig.max_turns', () => {
  it('rejects a max_turns of 1, which would leave the attorney silent', async () => {
    const plain = config();
    plain.max_turns = 1;

    await expect(parseAndValidate(CouncilConfig, plain)).rejects.toThrow('max_turns');
  });

  it('accepts a max_turns of 2', async () => {
    const plain = config();
    plain.max_turns = 2;

    const result = await parseAndValidate(CouncilConfig, plain);

    expect(result.max_turns).toBe(2);
  });
});
