import { existsSync, rmSync } from 'node:fs';
import { delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

import { RetryableError } from '#src/common/retryable-error.js';
import type { CouncilConfig, RoleConfig } from '#src/config/council-config.dto.js';

import { fakeCli, type FakeCli } from '../../test/helpers/fakeCli.js';
import { ClaudeAdapter } from './claude.adapter.js';
import { repoMcpConfig } from './repo-mcp-config.js';

const originalEnv = process.env;
const serverPath = fileURLToPath(new URL('./repo-mcp.ts', import.meta.url));
const schema = { type: 'object', properties: { verdict: { type: 'string' } } };
const success = { is_error: false, structured_output: { verdict: 'approve' } };
let cli: FakeCli;

const run = (tools: RoleConfig['tools'], behaviour: Parameters<typeof fakeCli>[1] = {}) => {
  cli = fakeCli('claude', { stdout: JSON.stringify(success), ...behaviour });
  process.env.PATH = `${cli.directory}${delimiter}${originalEnv.PATH}`;

  const config = { retry: { cli_timeout_seconds: 30 } } as CouncilConfig;
  const role: RoleConfig = {
    engine: 'claude',
    model: 'opus',
    effort: 'high',
    skill_path: './skills/judge/SKILL.md',
    tools,
  };

  return new ClaudeAdapter(config).run({
    role,
    prompt: 'Judge this pull request',
    schema,
    clonePath: '/clones/42',
  });
};

const baseArguments = [
  '-p',
  '--restricted',
  '--strict-mcp-config',
  '--disable-slash-commands',
  '--no-session-persistence',
  '--output-format',
  'json',
  '--json-schema',
  JSON.stringify(schema),
  '--model',
  'opus',
  '--effort',
  'high',
  '--tools',
  '',
];

const mcpConfigFor = (toolNames: string) =>
  JSON.stringify({
    mcpServers: {
      repo: { command: process.execPath, args: [serverPath, '/clones/42', toolNames] },
    },
  });

describe('ClaudeAdapter', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
    rmSync(cli?.directory ?? '', { recursive: true, force: true });
  });

  it('passes exactly the arguments of a role with all three tools, in order', async () => {
    await run(['grep', 'glob', 'read']);

    expect(cli.readRecording().args).toStrictEqual([
      ...baseArguments,
      '--mcp-config',
      mcpConfigFor('grep,glob,read'),
      '--allowedTools',
      'mcp__repo__grep,mcp__repo__glob,mcp__repo__read',
    ]);
  });

  it('allows and serves only read to a role with only read', async () => {
    await run(['read']);

    expect(cli.readRecording().args).toStrictEqual([
      ...baseArguments,
      '--mcp-config',
      mcpConfigFor('read'),
      '--allowedTools',
      'mcp__repo__read',
    ]);
  });

  it('gives a role without tools neither a server nor allowed tools', async () => {
    await run([]);

    expect(cli.readRecording().args).toStrictEqual(baseArguments);
  });

  it('sends the prompt on stdin and in no argument', async () => {
    await run(['read']);

    const { args, stdin } = cli.readRecording();
    expect(stdin).toBe('Judge this pull request');
    expect(args.join(' ')).not.toContain('Judge this pull request');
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

  it('rejects exit 1 with is_error as a RetryableError containing result', async () => {
    const stdout = JSON.stringify({ subtype: 'success', is_error: true, result: 'Usage limit' });
    const failure = run(['read'], { stdout, exitCode: 1 });

    await expect(failure).rejects.toThrow(RetryableError);
    await expect(failure).rejects.toThrow('Usage limit');
  });

  it('rejects exit 0 with is_error as a RetryableError', async () => {
    const stdout = JSON.stringify({ ...success, is_error: true });

    await expect(run(['read'], { stdout })).rejects.toThrow(RetryableError);
  });

  it('rejects exit 0 without structured_output as a RetryableError', async () => {
    const stdout = JSON.stringify({ is_error: false, result: 'No structured answer' });

    await expect(run(['read'], { stdout })).rejects.toThrow(RetryableError);
  });

  it('names a server file that exists', () => {
    const [serverFile] = repoMcpConfig('/clones/42', ['read']).mcpServers.repo.args;

    expect(existsSync(serverFile)).toBe(true);
  });

  it('rejects a non-zero exit even when the output reports success', async () => {
    await expect(run(['read'], { exitCode: 1 })).rejects.toThrow(RetryableError);
  });

  it('gives stderr as the reason when there is no result', async () => {
    const stdout = JSON.stringify({ is_error: true });

    await expect(run(['read'], { stdout, stderr: 'Not logged in' })).rejects.toThrow(
      'Not logged in'
    );
  });
});
