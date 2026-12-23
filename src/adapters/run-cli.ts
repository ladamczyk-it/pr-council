import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

// Node reports a NUL byte in an argument as ERR_INVALID_ARG_VALUE.
const permanentStartErrorCodes = ['ENOENT', 'EACCES', 'E2BIG', 'ERR_INVALID_ARG_VALUE'];

const describeStartError = (binary: string, cause: NodeJS.ErrnoException): Error => {
  const message = `${binary} did not start: ${cause.message}`;

  return permanentStartErrorCodes.includes(cause.code ?? '')
    ? new Error(message, { cause })
    : new RetryableError(message, { cause });
};

const startCli = (
  { binary, args }: Command,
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

    const { pid } = child;
    // The start failed, and 'error' follows.
    if (pid === undefined) {
      return;
    }

    const stdoutChunks: Buffer[] = [];
    let stdoutByteCount = 0;
    let stderr = '';
    let stopReason: string | undefined;

    let killTimer: NodeJS.Timeout | undefined;
    let drainTimer: NodeJS.Timeout | undefined;

    const signalGroup = (signal: NodeJS.Signals): void => {
      try {
        process.kill(-pid, signal);
      } catch {
        // ESRCH: the group is gone already. Rethrowing from a timer would crash the service.
      }
    };

    const stop = (reason: string): void => {
      if (stopReason) {
        return;
      }

      stopReason = reason;
      signalGroup('SIGTERM');
      killTimer = setTimeout(() => signalGroup('SIGKILL'), 5000);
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
    child.on('exit', () => {
      clearTimeout(deadline);
      clearTimeout(killTimer);
      signalGroup('SIGKILL');
      // A child that left the group can hold the pipes open, and 'close' would never come.
      drainTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 5000);
    });
    child.on('close', (exitCode, signal) => {
      clearTimeout(killTimer);
      clearTimeout(drainTimer);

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
