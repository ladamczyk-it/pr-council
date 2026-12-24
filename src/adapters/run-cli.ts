import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { superviseProcessGroup } from '#src/common/process-group.js';
import { RetryableError } from '#src/common/retryable-error.js';

interface Command {
  binary: 'claude' | 'agy';
  args: string[];
  /** Goes to stdin. */
  input: string;
  /** Written to .agents/mcp_config.json in the working directory. */
  mcpConfig?: object;
  timeoutInSeconds: number;
}

interface Execution {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const stdoutByteLimit = 10 * 1024 * 1024;
const stderrCharacterLimit = 100_000;
const versionCheckTimeoutInMilliseconds = 5000;

// Node reports a NUL byte in an argument as ERR_INVALID_ARG_VALUE.
const permanentStartErrorCodes = ['ENOENT', 'EACCES', 'E2BIG', 'ERR_INVALID_ARG_VALUE'];

const describeStartError = (binary: string, cause: NodeJS.ErrnoException): Error => {
  const message = `${binary} did not start: ${cause.message}`;

  return permanentStartErrorCodes.includes(cause.code ?? '')
    ? new Error(message, { cause })
    : new RetryableError(message, { cause });
};

const startCli = (
  { binary, args }: Pick<Command, 'binary' | 'args'>,
  workingDirectory: string
): ChildProcessWithoutNullStreams => {
  const { PATH, HOME, LANG } = process.env;

  try {
    return spawn(binary, args, {
      cwd: workingDirectory,
      env: { PATH, HOME, LANG },
      // The CLI leads its own process group, so a signal reaches its children too.
      detached: true,
    });
  } catch (error) {
    // spawn throws E2BIG instead of emitting it.
    throw describeStartError(binary, error as Error);
  }
};

const execute = (command: Command, workingDirectory: string): Promise<Execution> =>
  new Promise((resolve, reject) => {
    const { binary, input, timeoutInSeconds } = command;
    const child = startCli(command, workingDirectory);
    child.on('error', (error) => reject(describeStartError(binary, error)));

    // The start failed, and 'error' follows.
    if (child.pid === undefined) {
      return;
    }

    const stdoutChunks: Buffer[] = [];
    let stdoutByteCount = 0;
    let stderr = '';
    let stopReason: string | undefined;

    const stopGroup = superviseProcessGroup(child);

    const stop = (reason: string): void => {
      if (stopReason) {
        return;
      }

      stopReason = reason;
      stopGroup();
    };

    const deadline = setTimeout(
      () => stop(`hit its timeout of ${timeoutInSeconds} s`),
      timeoutInSeconds * 1000
    );

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutByteCount += chunk.length;

      if (stdoutByteCount > stdoutByteLimit) {
        stop('printed more than 10 MiB');
      } else {
        stdoutChunks.push(chunk);
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-stderrCharacterLimit);
    });
    child.on('exit', () => clearTimeout(deadline));
    child.on('close', (exitCode, signal) => {
      if (stopReason) {
        reject(new RetryableError(`${binary} ${stopReason}`));
      } else if (exitCode === null) {
        reject(new RetryableError(`${binary} was ended by ${signal}`));
      } else {
        resolve({ exitCode, stdout: Buffer.concat(stdoutChunks).toString(), stderr });
      }
    });
    // EPIPE when the CLI exits without reading; its exit code tells more.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });

/** Rejects unless `<binary> --version` exits with code 0 within 5 seconds. */
export const checkCliStarts = (binary: Command['binary']): Promise<void> =>
  new Promise((resolve, reject) => {
    // agy runs the hooks of the folder it starts in, and only root can write to /.
    const child = startCli({ binary, args: ['--version'] }, '/');
    child.on('error', (error) => reject(describeStartError(binary, error)));

    // The start failed, and 'error' follows.
    if (child.pid === undefined) {
      return;
    }

    const stopGroup = superviseProcessGroup(child);
    const fail = (ending: string): void => reject(new Error(`${binary} --version ${ending}`));
    const deadline = setTimeout(() => {
      fail('did not finish within 5 s');
      stopGroup();
    }, versionCheckTimeoutInMilliseconds);

    // Not 'close': a child that left the process group can hold the pipes open.
    child.on('exit', (exitCode, signal) => {
      clearTimeout(deadline);

      if (exitCode === 0) {
        resolve();
      } else if (exitCode === null) {
        fail(`was ended by ${signal}`);
      } else {
        fail(`exited with code ${exitCode}`);
      }
    });
    // Unread output would fill the pipe and stall the CLI.
    child.stdout.resume();
    child.stderr.resume();
    child.stdin.end();
  });

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

// A full disk or too many open files usually passes, so the case is worth another try.
const failPreparation = (cause: NodeJS.ErrnoException): never => {
  throw new RetryableError(`could not prepare the working directory: ${cause.message}`, { cause });
};

/** Runs an AI CLI without a shell, away from the clone and the service's secrets. */
export const runCli = async (
  command: Command
): Promise<{ exitCode: number; output: Record<string, unknown>; stderr: string }> => {
  const workingDirectory = await mkdtemp(join(tmpdir(), 'pr-council-')).catch(failPreparation);

  try {
    if (command.mcpConfig) {
      await mkdir(join(workingDirectory, '.agents')).catch(failPreparation);
      await writeFile(
        join(workingDirectory, '.agents/mcp_config.json'),
        JSON.stringify(command.mcpConfig)
      ).catch(failPreparation);
    }

    const { exitCode, stdout, stderr } = await execute(command, workingDirectory);
    const output = parseJson(stdout);

    if (typeof output !== 'object' || output === null || Array.isArray(output)) {
      throw new RetryableError(
        `${command.binary} exited with code ${exitCode} without a JSON object on stdout: ${stderr.slice(-800)}`
      );
    }

    return { exitCode, output: output as Record<string, unknown>, stderr };
  } finally {
    // A failed removal must not replace the result.
    await rm(workingDirectory, { recursive: true, force: true, maxRetries: 3 }).catch(
      () => undefined
    );
  }
};
