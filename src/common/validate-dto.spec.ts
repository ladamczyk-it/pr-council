import { readFileSync } from 'node:fs';

import { parse } from 'yaml';

import { CouncilConfig } from '#src/config/council-config.dto.js';

import { parseAndValidate } from './validate-dto.js';

const config = (): CouncilConfig =>
  parse(readFileSync('council.config.yaml', 'utf8')) as CouncilConfig;

describe('parseAndValidate', () => {
  it('returns nested class instances', async () => {
    const result = await parseAndValidate(CouncilConfig, config());

    expect(result).toBeInstanceOf(CouncilConfig);
    expect(result.max_turns).toBe(5);
  });

  it('names the path of a nested problem', async () => {
    const plain = config();
    Object.assign(plain.roles.judge, { tools: ['bash'] });

    await expect(parseAndValidate(CouncilConfig, plain)).rejects.toThrow('roles.judge.tools:');
  });

  it('rejects unknown properties', async () => {
    await expect(
      parseAndValidate(CouncilConfig, { ...config(), max_budget_usd: 1 })
    ).rejects.toThrow('max_budget_usd');
  });

  it.each([[[]], [null], ['text']])('rejects %j', async (plain) => {
    await expect(parseAndValidate(CouncilConfig, plain)).rejects.toThrow('expected an object');
  });
});
