import { chmodSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';

import { fakeCli, type FakeCli } from '../../test/helpers/fakeCli.js';

// A full disk cannot be produced for real. Every call goes through unless a spec says otherwise.
const fsPromises = await import('node:fs/promises');
jest.unstable_mockModule('node:fs/promises', () => ({
  ...fsPromises,
  mkdtemp: jest.fn(fsPromises.mkdtemp),
  writeFile: jest.fn(fsPromises.writeFile),
}));
const { mkdtemp, writeFile } = await import('node:fs/promises');
const { checkCliStarts, runCli } = await import('./run-cli.js');

const originalEnv = process.env;
let cli: FakeCli;

const run = (
  behaviour: Parameters<typeof fakeCli>[1] = {},
  command: Partial<Parameters<typeof runCli>[0]> = {}
) => {
  cli = fakeCli('claude', behaviour);
  process.env.PATH = `${cli.directory}${delimiter}${originalEnv.PATH}`;

  return runCli({ binary: 'claude', args: [], input: '', timeoutInSeconds: 30, ...command });
};

const overTenMebibytes = JSON.stringify({ text: 'x'.repeat(10 * 1024 * 1024) });

// A killed orphan stays visible until init reaps it.
const isGone = async (pid: number | undefined, attempts = 100): Promise<boolean> => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      process.kill(Number(pid), 0);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }

    await setTimeout(50);
  }

  return false;
};

const failureOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error
  );

describe('RetryableError', () => {
  it('cuts the message of a RetryableError to 1000 characters', () => {
    expect(new RetryableError('x'.repeat(5000)).message).toBe('x'.repeat(1000));
  });
});

describe('runCli', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
    rmSync(cli.directory, { recursive: true, force: true });
  });

  it('resolves with the JSON object on stdout and exit code 0', async () => {
    const result = await run({ stdout: '{"answer":42}' });

    expect(result).toStrictEqual({ exitCode: 0, output: { answer: 42 }, stderr: '' });
  });

  it('resolves with exit code 1 when the CLI failed but printed a JSON object', async () => {
    const result = await run({ stdout: '{"is_error":true}', stderr: 'quota', exitCode: 1 });

    expect(result).toStrictEqual({ exitCode: 1, output: { is_error: true }, stderr: 'quota' });
  });

  it('hands the CLI exactly the arguments and the stdin it was given', async () => {
    await run({}, { args: ['-p', '$(id) "quoted"; *', ''], input: 'zażółć\n`id`\n' });

    const { args, stdin } = cli.readRecording();

    expect(args).toStrictEqual(['-p', '$(id) "quoted"; *', '']);
    expect(stdin).toBe('zażółć\n`id`\n');
  });

  it('hides every variable but PATH, HOME and LANG from the CLI', async () => {
    Object.assign(process.env, {
      HOME: '/home/council',
      LANG: 'C.UTF-8',
      GITHUB_TOKEN: 'secret',
      GITHUB_WEBHOOK_SECRET: 'secret',
      FOO_SECRET: 'secret',
    });

    await run();

    const { env } = cli.readRecording();
    // macOS adds this one to every process.
    delete env.__CF_USER_TEXT_ENCODING;

    expect(env).toStrictEqual({
      PATH: process.env.PATH,
      HOME: '/home/council',
      LANG: 'C.UTF-8',
    });
  });

  it('starts the CLI in an empty directory', async () => {
    await run();

    expect(cli.readRecording().workingDirectoryEntries).toStrictEqual([]);
  });

  it('writes mcpConfig to .agents/mcp_config.json in the working directory', async () => {
    await run({}, { mcpConfig: { mcpServers: { repo: { command: 'node' } } } });

    const { mcpConfig, workingDirectoryEntries } = cli.readRecording();

    expect(mcpConfig).toBe('{"mcpServers":{"repo":{"command":"node"}}}');
    expect(workingDirectoryEntries).toStrictEqual(['.agents']);
  });

  it('removes the working directory after success', async () => {
    await run({}, { mcpConfig: {} });

    expect(existsSync(cli.readRecording().workingDirectory)).toBe(false);
  });

  it('rejects a working directory that cannot be created with a RetryableError', async () => {
    const cause = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    jest.mocked(mkdtemp).mockRejectedValueOnce(cause);

    const error = await failureOf(run());

    expect(error).toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('cause', cause);
  });

  it('rejects a failed mcp_config.json write with a RetryableError', async () => {
    const cause = Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
    jest.mocked(writeFile).mockRejectedValueOnce(cause);

    const error = await failureOf(run({}, { mcpConfig: {} }));

    expect(error).toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('cause', cause);
  });

  it('rejects text that is not JSON with the exit code and the end of stderr', async () => {
    const error = await failureOf(
      run({ stdout: 'Not logged in', stderr: `${'x'.repeat(5000)} token expired`, exitCode: 3 })
    );

    expect(error).toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('message', expect.stringContaining('code 3'));
    expect(error).toHaveProperty('message', expect.stringMatching(/ token expired$/));
  });

  it('rejects a JSON array with a RetryableError', async () => {
    await expect(run({ stdout: '[]' })).rejects.toThrow(RetryableError);
  });

  it('rejects more than 10 MiB on stdout with a RetryableError', async () => {
    const error = await failureOf(run({ stdout: overTenMebibytes }));

    expect(error).toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('message', expect.stringContaining('10 MiB'));
  });

  it('removes the working directory after a failure', async () => {
    await expect(run({ stdout: overTenMebibytes })).rejects.toThrow(RetryableError);

    expect(existsSync(cli.readRecording().workingDirectory)).toBe(false);
  });

  it('ends a CLI that ignores SIGTERM, and its child, after the timeout', async () => {
    const error = await failureOf(
      run({ ignoresSigterm: true, child: 'inGroup' }, { timeoutInSeconds: 2 })
    );
    const { pid, childPid } = cli.readRecording();

    expect(error).toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('message', expect.stringContaining('timeout'));
    expect(await isGone(pid)).toBe(true);
    expect(await isGone(childPid)).toBe(true);
  }, 20_000);

  it('ends a child that a successful CLI left running', async () => {
    await run({ child: 'inGroup' });

    expect(await isGone(cli.readRecording().childPid)).toBe(true);
  }, 10_000);

  it('resolves when a child that left the process group still holds stdout', async () => {
    const result = await run({ stdout: '{"answer":42}', child: 'escaped' });
    process.kill(Number(cli.readRecording().childPid), 'SIGKILL');

    expect(result.output).toStrictEqual({ answer: 42 });
  }, 20_000);

  it('resolves when the timeout passes after the CLI exited, while its output is still held', async () => {
    const result = await run(
      { stdout: '{"answer":42}', child: 'escaped' },
      { timeoutInSeconds: 2 }
    ).finally(() => process.kill(Number(cli.readRecording().childPid), 'SIGKILL'));

    expect(result.output).toStrictEqual({ answer: 42 });
  }, 20_000);

  it('resolves when the CLI exits without reading a 1 MiB stdin', async () => {
    const result = await run(
      { stdout: '{"answer":42}', readsStdin: false },
      { input: 'x'.repeat(1024 * 1024) }
    );

    expect(result.output).toStrictEqual({ answer: 42 });
  });

  it('names a missing binary in an error that is not retryable', async () => {
    cli = fakeCli('agy');
    process.env.PATH = cli.directory;

    const error = await failureOf(
      runCli({ binary: 'claude', args: [], input: '', timeoutInSeconds: 30 })
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('message', expect.stringMatching(/^claude /));
  });

  it('rejects an argument of 200,000 bytes with an error that is not retryable', async () => {
    const error = await failureOf(run({}, { args: ['x'.repeat(200_000)] }));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('message', expect.stringMatching(/^claude .*E2BIG/));
  });

  it('rejects a NUL byte in an argument with an error that is not retryable', async () => {
    const error = await failureOf(run({}, { args: ['nul\0byte'] }));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('message', expect.stringMatching(/^claude .*null bytes/));
  });

  it('rejects any other start error with a RetryableError', async () => {
    cli = fakeCli('agy');
    // A symlink to itself fails with ELOOP.
    symlinkSync('claude', join(cli.directory, 'claude'));
    process.env.PATH = cli.directory;

    const error = await failureOf(
      runCli({ binary: 'claude', args: [], input: '', timeoutInSeconds: 30 })
    );

    expect(error).toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('message', expect.stringMatching(/^claude .*ELOOP/));
  });

  it('names a binary that is not executable in an error that is not retryable', async () => {
    cli = fakeCli('claude');
    chmodSync(join(cli.directory, 'claude'), 0o644);
    process.env.PATH = cli.directory;

    const error = await failureOf(
      runCli({ binary: 'claude', args: [], input: '', timeoutInSeconds: 30 })
    );

    expect(error).not.toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('message', expect.stringMatching(/^claude .*EACCES/));
  });

  it('names the signal that ended the CLI, even after a JSON object', async () => {
    const error = await failureOf(run({ signal: 'SIGABRT' }));

    expect(error).toBeInstanceOf(RetryableError);
    expect(error).toHaveProperty('message', expect.stringContaining('SIGABRT'));
  });

  it('keeps only the last 100,000 characters of stderr', async () => {
    const { stderr } = await run({ stderr: `${'x'.repeat(150_000)}end` });

    expect(stderr).toBe(`${'x'.repeat(99_997)}end`);
  });
});

describe('checkCliStarts', () => {
  const check = (behaviour: Parameters<typeof fakeCli>[1] = {}): Promise<void> => {
    cli = fakeCli('claude', behaviour);
    process.env.PATH = `${cli.directory}${delimiter}${originalEnv.PATH}`;

    return checkCliStarts('claude');
  };

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
    rmSync(cli.directory, { recursive: true, force: true });
  });

  it('resolves for a CLI that exits 0', async () => {
    await expect(check()).resolves.toBeUndefined();
  });

  it('hands the CLI only --version and an empty, closed stdin', async () => {
    await check();

    const { args, stdin } = cli.readRecording();

    expect(args).toStrictEqual(['--version']);
    expect(stdin).toBe('');
  });

  it('hands the CLI no variable but PATH, HOME and LANG', async () => {
    Object.assign(process.env, {
      HOME: '/home/council',
      LANG: 'C.UTF-8',
      GITHUB_WEBHOOK_SECRET: 'secret',
    });

    await check();

    const { env } = cli.readRecording();
    // macOS adds this one to every process.
    delete env.__CF_USER_TEXT_ENCODING;

    expect(env).toStrictEqual({
      PATH: process.env.PATH,
      HOME: '/home/council',
      LANG: 'C.UTF-8',
    });
  });

  it('starts the CLI in /', async () => {
    await check();

    expect(cli.readRecording().workingDirectory).toBe('/');
  });

  it('rejects a CLI that exits 3 with its exit code, without its stderr', async () => {
    const error = await failureOf(check({ exitCode: 3, stderr: 'token expired' }));

    expect(error).toHaveProperty('message', 'claude --version exited with code 3');
  });

  it('names the signal that ended the CLI', async () => {
    const error = await failureOf(check({ signal: 'SIGTERM' }));

    expect(error).toHaveProperty('message', 'claude --version was ended by SIGTERM');
  });

  it('rejects a missing binary as one that did not start', async () => {
    cli = fakeCli('agy');
    // The fake needs node, and nothing else may be found.
    symlinkSync(process.execPath, join(cli.directory, 'node'));
    process.env.PATH = cli.directory;

    const error = await failureOf(checkCliStarts('claude'));

    expect(error).toHaveProperty('message', expect.stringMatching(/^claude did not start: /));
  });

  it('rejects a CLI that ignores SIGTERM after 5 s', async () => {
    const startedAt = Date.now();

    const error = await failureOf(check({ ignoresSigterm: true }));

    expect(Date.now() - startedAt).toBeLessThan(6000);
    expect(error).toHaveProperty('message', 'claude --version did not finish within 5 s');
    // SIGKILL comes 5 s after SIGTERM, later than isGone waits by default.
    expect(await isGone(cli.readRecording().pid, 200)).toBe(true);
  }, 20_000);

  it('resolves while an escaped child still holds the pipes', async () => {
    const startedAt = Date.now();

    await check({ child: 'escaped' }).finally(() =>
      process.kill(Number(cli.readRecording().childPid), 'SIGKILL')
    );

    expect(Date.now() - startedAt).toBeLessThan(2000);
  }, 20_000);

  it('resolves for a CLI that prints more than a pipe holds', async () => {
    const output = 'x'.repeat(1024 * 1024);

    await expect(check({ stdout: output, stderr: output })).resolves.toBeUndefined();
  }, 10_000);
});
