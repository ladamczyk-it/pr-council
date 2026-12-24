import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

interface Behaviour {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  readsStdin?: boolean;
  /** Keeps running until SIGKILL, or a minute, so a failed spec leaves nothing behind. */
  ignoresSigterm?: boolean;
  /** Starts a child that also ignores SIGTERM; an escaped one leaves the process group and holds the pipes. */
  child?: 'inGroup' | 'escaped';
  /** Ends itself with this signal after printing. */
  signal?: NodeJS.Signals;
}

interface Recording {
  args: string[];
  env: Record<string, string>;
  stdin: string;
  workingDirectory: string;
  workingDirectoryEntries: string[];
  mcpConfig?: string;
  pid: number;
  childPid?: number;
}

export interface FakeCli {
  /** Put it first on PATH, and remove it afterwards. */
  directory: string;
  readRecording: () => Recording;
  countStarts: () => number;
}

// Runs in the executable, so it may use nothing from this file.
const main = async (
  behaviour: Behaviour,
  recordingPath: string,
  startsPath: string
): Promise<void> => {
  const { spawn } = process.getBuiltinModule('node:child_process');
  const fs = process.getBuiltinModule('node:fs');
  const mcpConfigPath = '.agents/mcp_config.json';

  fs.appendFileSync(startsPath, 'start\n');

  if (behaviour.ignoresSigterm) {
    process.on('SIGTERM', () => undefined);
    setTimeout(() => undefined, 60_000);
  }

  const isEscaped = behaviour.child === 'escaped';
  const child =
    behaviour.child &&
    spawn(
      process.execPath,
      ['-e', 'process.on("SIGTERM", () => undefined); setTimeout(() => undefined, 60_000)'],
      { detached: isEscaped, stdio: isEscaped ? 'inherit' : 'ignore' }
    );
  child?.unref();

  let stdin = '';
  if (behaviour.readsStdin ?? true) {
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      stdin += chunk;
    }
  }

  fs.writeFileSync(
    recordingPath,
    JSON.stringify({
      args: process.argv.slice(2),
      env: process.env,
      stdin,
      workingDirectory: process.cwd(),
      workingDirectoryEntries: fs.readdirSync('.'),
      mcpConfig: fs.existsSync(mcpConfigPath) ? fs.readFileSync(mcpConfigPath, 'utf8') : undefined,
      pid: process.pid,
      childPid: child?.pid,
    })
  );

  process.stderr.write(behaviour.stderr ?? '');
  process.stdout.write(behaviour.stdout ?? '{}');
  process.exitCode = behaviour.exitCode ?? 0;

  if (behaviour.signal) {
    process.kill(process.pid, behaviour.signal);
  }
};

/** The behaviour is baked into the script, because runCli strips the environment. */
export const fakeCli = (binary: 'claude' | 'agy', behaviour: Behaviour = {}): FakeCli => {
  const directory = mkdtempSync(join(tmpdir(), 'fake-cli-'));
  const recordingPath = join(directory, 'recording.json');
  const startsPath = join(directory, 'starts');

  writeFileSync(
    join(directory, binary),
    `#!/usr/bin/env node\n(${main})(${JSON.stringify(behaviour)}, ${JSON.stringify(recordingPath)}, ${JSON.stringify(startsPath)});\n`,
    { mode: 0o755 }
  );

  return {
    directory,
    readRecording: () => JSON.parse(readFileSync(recordingPath, 'utf8')) as Recording,
    countStarts: () =>
      existsSync(startsPath) ? readFileSync(startsPath, 'utf8').split('\n').length - 1 : 0,
  };
};

/** PATH then holds only the fakes and node, so no real CLI can be found. Returns the folders to remove. */
export const putOnlyOnPath = (clis: FakeCli[]): string[] => {
  const nodeDirectory = mkdtempSync(join(tmpdir(), 'node-only-'));
  symlinkSync(process.execPath, join(nodeDirectory, 'node'));
  const directories = [nodeDirectory, ...clis.map((cli) => cli.directory)];
  process.env.PATH = directories.join(delimiter);

  return directories;
};
