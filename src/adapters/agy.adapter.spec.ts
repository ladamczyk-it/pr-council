import { existsSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import type { CouncilConfig, RoleConfig } from '#src/config/council-config.dto.js';

import { fakeCli, type FakeCli } from '../../test/helpers/fakeCli.js';
import { AgyAdapter } from './agy.adapter.js';
import { repoMcpConfig } from './repo-mcp-config.js';

const originalEnv = process.env;
const schema = { type: 'object', properties: { verdict: { type: 'string' } } };
const success = { status: 'SUCCESS', structured_output: { verdict: 'approve' } };
let cli: FakeCli;

const run = (
  tools: RoleConfig['tools'],
  behaviour: Parameters<typeof fakeCli>[1] = {},
  prompt = 'Judge this pull request'
) => {
  cli = fakeCli('agy', { stdout: JSON.stringify(success), ...behaviour });
  process.env.PATH = `${cli.directory}${delimiter}${originalEnv.PATH}`;

  const config = { retry: { cli_timeout_seconds: 30 } } as CouncilConfig;
  const role: RoleConfig = {
    engine: 'agy',
    model: 'gemini-pro',
    effort: 'high',
    skill_path: './skills/judge/SKILL.md',
    tools,
  };

  return new AgyAdapter(config).run({ role, prompt, schema, clonePath: '/clones/42' });
};

const argumentsWith = (allow: string[], deny: string[]) => [
  '--no-server',
  '--sandbox',
  '--output-format',
  'json',
  '--json-schema',
  JSON.stringify(schema),
  '--model',
  'gemini-pro',
  '--effort',
  'high',
  '--settings',
  JSON.stringify({ permissions: { allow, deny } }),
  '-p=Judge this pull request',
];

const denied = ['command(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'read_file(*)'];

describe('AgyAdapter', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
    rmSync(cli?.directory ?? '', { recursive: true, force: true });
  });

  it('passes exactly the arguments of a role with all three tools, in order', async () => {
    await run(['grep', 'glob', 'read']);

    expect(cli.readRecording().args).toStrictEqual(
      argumentsWith(['mcp(repo/grep)', 'mcp(repo/glob)', 'mcp(repo/read)'], denied)
    );
  });

  it("writes the repository server config into the role's working directory", async () => {
    await run(['grep', 'glob', 'read']);

    expect(JSON.parse(String(cli.readRecording().mcpConfig))).toStrictEqual(
      repoMcpConfig('/clones/42', ['grep', 'glob', 'read'])
    );
  });

  it('allows only read to a role with only read', async () => {
    await run(['read']);

    expect(cli.readRecording().args).toStrictEqual(argumentsWith(['mcp(repo/read)'], denied));
  });

  it('denies every MCP tool and writes no server config for a role without tools', async () => {
    await run([]);

    const { args, mcpConfig } = cli.readRecording();
    expect(args).toStrictEqual(argumentsWith([], [...denied, 'mcp(*)']));
    expect(mcpConfig).toBeUndefined();
  });

  it('passes no GITHUB_ variable to the CLI', async () => {
    process.env.GITHUB_TOKEN = 'ghp_secret';

    await run(['read']);

    const names = Object.keys(cli.readRecording().env);
    expect(names.filter((name) => name.startsWith('GITHUB_'))).toStrictEqual([]);
  });

  it('returns structured_output on success', async () => {
    await expect(run(['read'])).resolves.toStrictEqual({ verdict: 'approve' });
  });

  it('rejects status ERROR with exit 1 as a RetryableError containing error', async () => {
    const stdout = JSON.stringify({ status: 'ERROR', error: 'Quota exceeded' });
    const failure = run(['read'], { stdout, exitCode: 1 });

    await expect(failure).rejects.toThrow(RetryableError);
    await expect(failure).rejects.toThrow('Quota exceeded');
  });

  it('rejects SUCCESS without structured_output as a RetryableError containing stderr', async () => {
    const stdout = JSON.stringify({ status: 'SUCCESS' });
    const failure = run(['read'], { stdout, stderr: 'Tool call denied' });

    await expect(failure).rejects.toThrow(RetryableError);
    await expect(failure).rejects.toThrow('Tool call denied');
  });

  it('passes a prompt of 131,068 bytes to the CLI unchanged', async () => {
    const prompt = 'a'.repeat(131_068);

    await run(['read'], {}, prompt);

    expect(cli.readRecording().args.at(-1)).toBe(`-p=${prompt}`);
  });

  it('refuses a prompt of 131,069 bytes with a permanent error before starting the CLI', async () => {
    const failure = run(['read'], {}, 'a'.repeat(131_069));

    await expect(failure).rejects.toThrow(UnreviewableError);
    await expect(failure).rejects.not.toThrow(RetryableError);
    expect(existsSync(join(cli.directory, 'recording.json'))).toBe(false);
  });

  it('says the pull request is too large when it refuses a prompt', async () => {
    await expect(run(['read'], {}, 'a'.repeat(131_069))).rejects.toThrow(
      'This pull request is too large to review. Split it into smaller pull requests.'
    );
  });

  it('counts the limit in bytes, not characters', async () => {
    await expect(run(['read'], {}, 'é'.repeat(70_000))).rejects.toThrow('too large to review');
  });

  it('removes NUL characters from the prompt', async () => {
    await run(['read'], {}, 'Judge \0this\0 pull request');

    expect(cli.readRecording().args.at(-1)).toBe('-p=Judge this pull request');
  });

  it('rejects a non-zero exit even when the output reports success', async () => {
    await expect(run(['read'], { exitCode: 1 })).rejects.toThrow(RetryableError);
  });

  it('rejects a failed status even on exit 0', async () => {
    const stdout = JSON.stringify({ ...success, status: 'ERROR' });

    await expect(run(['read'], { stdout })).rejects.toThrow(RetryableError);
  });
});
