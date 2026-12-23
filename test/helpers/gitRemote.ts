import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

interface GitCall {
  args: string[];
  env: Record<string, string>;
}

const originalPath = process.env.PATH ?? '';

/** Runs the real git, with nothing inherited: a git hook's GIT_DIR would point it at this repository. */
export const git = (directory: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=spec', '-c', 'user.email=spec@example.com', ...args], {
    cwd: directory,
    env: { PATH: originalPath },
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();

// Runs in the shim; it logs each call, and fails a fetch when the failure file exists.
const shim = (realGit: string, remotes: string, log: string, failure: string): string => `#!/bin/sh
{
  for argument in "$@"; do printf 'arg %s\\n' "$argument"; done
  env | sed 's/^/env /'
  echo end
} >> '${log}'
for argument in "$@"; do
  if [ "$argument" = fetch ] && [ -f '${failure}' ]; then
    cat '${failure}' >&2
    exit 128
  fi
done
exec '${realGit}' -c 'url.file://${remotes}/.insteadOf=https://github.com/' "$@"
`;

const parseCall = (block: string): GitCall => {
  const lines = block.split('\n');

  return {
    args: lines.filter((line) => line.startsWith('arg ')).map((line) => line.slice(4)),
    env: Object.fromEntries(
      lines
        .filter((line) => line.startsWith('env '))
        .map((line) => {
          const [name, ...value] = line.slice(4).split('=');

          return [name, value.join('=')];
        })
    ),
  };
};

/** A bare `acme/shop` that stands in for GitHub, reached through a `git` put first on PATH. */
export const gitRemote = () => {
  const root = mkdtempSync(join(tmpdir(), 'git-remote-'));
  const bare = join(root, 'remotes/acme/shop.git');
  const work = join(root, 'work');
  const bin = join(root, 'bin');
  const log = join(root, 'calls.log');
  const failure = join(root, 'fetch-failure');
  const realGit = execFileSync('sh', ['-c', 'command -v git'], {
    env: { PATH: originalPath },
    encoding: 'utf8',
  }).trim();

  [bare, work, bin].forEach((directory) => mkdirSync(directory, { recursive: true }));
  git(bare, 'init', '--bare');
  git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  git(work, 'init');
  writeFileSync(join(bin, 'git'), shim(realGit, join(root, 'remotes'), log, failure), {
    mode: 0o755,
  });

  return {
    /** Removed with the remote, so a spec may put its own files here. */
    root,
    path: [bin, originalPath].join(delimiter),
    /** Commits on top of `parent` and returns the SHA. Nothing is pushed. */
    commit(files: Record<string, string | { linkTo: string }>, parent?: string): string {
      if (parent) {
        git(work, 'checkout', '--quiet', '--detach', parent);
      }

      for (const [name, content] of Object.entries(files)) {
        mkdirSync(dirname(join(work, name)), { recursive: true });
        if (typeof content === 'string') {
          writeFileSync(join(work, name), content);
        } else {
          symlinkSync(content.linkTo, join(work, name));
        }

        git(work, 'add', name);
      }

      git(work, 'commit', '--quiet', '--allow-empty', '-m', 'commit');

      return git(work, 'rev-parse', 'HEAD');
    },
    push(sha: string, ref = 'refs/pull/1/head'): void {
      git(work, 'push', '--quiet', '--force', bare, `${sha}:${ref}`);
    },
    /** Every later fetch prints `stderr` and exits 128. */
    failFetch(stderr: string): void {
      writeFileSync(failure, stderr);
    },
    calls(): GitCall[] {
      return existsSync(log)
        ? readFileSync(log, 'utf8').split('\nend\n').slice(0, -1).map(parseCall)
        : [];
    },
    remove(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
};
