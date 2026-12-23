import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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

export const clonesRoot = '/tmp/pr-council';

export const cloneFolders = (names: RegExp): string[] =>
  existsSync(clonesRoot) ? readdirSync(clonesRoot).filter((name) => names.test(name)) : [];

export const removeCloneFolders = (names: RegExp): void =>
  cloneFolders(names).forEach((name) =>
    rmSync(join(clonesRoot, name), { recursive: true, force: true })
  );

/** Runs the real git, with nothing inherited: a git hook's GIT_DIR would point it at this repository. */
export const git = (directory: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=spec', '-c', 'user.email=spec@example.com', ...args], {
    cwd: directory,
    env: { PATH: originalPath },
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();

// Runs in the shim; it logs each call, and fails, floods or hangs a command that has a file for it.
const shim = (realGit: string, root: string): string => `#!/bin/sh
{
  for argument in "$@"; do printf 'arg %s\\n' "$argument"; done
  env | sed 's/^/env /'
  echo end
} >> '${root}/calls.log'
for argument in "$@"; do
  if [ -f '${root}/fail-'"$argument" ]; then
    cat '${root}/fail-'"$argument" >&2
    exit 128
  fi
  # Just over the 100 MiB that the service takes from git.
  if [ -f '${root}/flood-'"$argument" ]; then
    exec head -c 105000000 /dev/zero
  fi
  # A child of its own, as git has with git-remote-https; it outlives a signal to the shim alone.
  if [ -f '${root}/hang-child-'"$argument" ]; then
    sleep 30 >/dev/null 2>&1 &
    echo $! > '${root}/child.pid'
    wait
  fi
  # exec, so that killing the shim leaves nothing running.
  if [ -f '${root}/hang-'"$argument" ]; then
    exec sleep 30
  fi
done
exec '${realGit}' -c 'url.file://${root}/remotes/.insteadOf=https://github.com/' "$@"
`;

/** A string or bytes is a file, `null` deletes, `submodule` is a pointer to that commit. */
type Entry = string | Buffer | { linkTo: string } | { submodule: string } | null;

interface Bomb {
  size: number;
  copies: number;
  folders?: number;
  /** The listed entries are empty folders, and no blob is listed. */
  emptyFolders?: boolean;
}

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
  const realGit = execFileSync('sh', ['-c', 'command -v git'], {
    env: { PATH: originalPath },
    encoding: 'utf8',
  }).trim();

  [bare, work, bin].forEach((directory) => mkdirSync(directory, { recursive: true }));
  git(bare, 'init', '--bare');
  git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  git(work, 'init');
  writeFileSync(join(bin, 'git'), shim(realGit, root), { mode: 0o755 });
  let chains = 0;

  return {
    /** Removed with the remote, so a spec may put its own files here. */
    root,
    path: [bin, originalPath].join(delimiter),
    /** Commits on top of `parent` and returns the SHA. Nothing is pushed. */
    commit(files: Record<string, Entry>, parent?: string): string {
      if (parent) {
        git(work, 'checkout', '--quiet', '--detach', parent);
      }

      for (const [name, content] of Object.entries(files)) {
        if (content === null) {
          git(work, 'rm', '--quiet', name);
          continue;
        }

        if (typeof content === 'object' && 'submodule' in content) {
          git(work, 'update-index', '--add', '--cacheinfo', `160000,${content.submodule},${name}`);
          continue;
        }

        const path = join(work, name);
        mkdirSync(dirname(path), { recursive: true });
        // A symlink can't be made over a file, and writing to one follows it.
        rmSync(path, { force: true });
        if (typeof content === 'string' || Buffer.isBuffer(content)) {
          writeFileSync(path, content);
        } else {
          symlinkSync(content.linkTo, path);
        }

        git(work, 'add', name);
      }

      git(work, 'commit', '--quiet', '--allow-empty', '-m', 'commit');

      return git(work, 'rev-parse', 'HEAD');
    },
    /**
     * `count` empty commits on top of `parent`, or from a new root without one; the first of them
     * also merges `merged`. Returns the last SHA.
     */
    chain(count: number, parent?: string, merged?: string): string {
      chains += 1;
      const branch = `refs/heads/chain-${chains}`;
      const time = Math.floor(Date.now() / 1000);
      const stream = Array.from({ length: count }, (_value, index) =>
        [
          `commit ${branch}`,
          `committer spec <spec@example.com> ${time} +0000`,
          `data <<END\n${branch} ${index}\nEND`,
          ...(index === 0 && parent ? [`from ${parent}`] : []),
          ...(index === 0 && merged ? [`merge ${merged}`] : []),
          '',
        ].join('\n')
      ).join('\n');
      execFileSync(realGit, ['fast-import', '--quiet'], {
        cwd: work,
        env: { PATH: originalPath },
        input: stream,
      });

      return git(work, 'rev-parse', branch);
    },
    /** A commit on `parent` whose tree lists one blob of `size` bytes, or an empty folder, `copies` x `folders` times. */
    bomb(parent: string, { size, copies, folders = 0, emptyFolders = false }: Bomb): string {
      const make = (input: string, ...args: string[]) =>
        execFileSync(realGit, args, {
          cwd: work,
          env: { PATH: originalPath },
          input,
          encoding: 'utf8',
        }).trim();
      const leaf = emptyFolders
        ? `040000 tree ${make('', 'mktree')}`
        : `100644 blob ${make('x'.repeat(size), 'hash-object', '-w', '--stdin')}`;
      const listing = (count: number, entry: string) =>
        Array.from({ length: count }, (_value, index) => `${entry}\t${index}\n`).join('');
      let tree = make(listing(copies, leaf), 'mktree');

      if (folders > 0) {
        tree = make(listing(folders, `040000 tree ${tree}`), 'mktree');
      }

      return git(work, 'commit-tree', tree, '-p', parent, '-m', 'bomb');
    },
    push(sha: string, ref = 'refs/pull/1/head'): void {
      git(work, 'push', '--quiet', '--force', bare, `${sha}:${ref}`);
    },
    /** Every later fetch prints `stderr` and exits 128. */
    failFetch(stderr: string): void {
      writeFileSync(join(root, 'fail-fetch'), stderr);
    },
    /** Every later `git checkout` exits 128, so that a tree that gets this far is never written. */
    failCheckout(): void {
      writeFileSync(join(root, 'fail-checkout'), 'fatal: broken');
    },
    /** Every later `git diff` prints `stderr` and exits 128. */
    failDiff(stderr: string): void {
      writeFileSync(join(root, 'fail-diff'), stderr);
    },
    /** Every later `git diff` prints more than 100 MiB. */
    floodDiff(): void {
      writeFileSync(join(root, 'flood-diff'), '');
    },
    /** Every later `git diff` hangs. */
    hangDiff(): void {
      writeFileSync(join(root, 'hang-diff'), '');
    },
    /** Every later `git merge-base` exits 128. */
    failMergeBase(): void {
      writeFileSync(join(root, 'fail-merge-base'), 'fatal: broken');
    },
    /** Every later fetch hangs. */
    hangFetch(): void {
      writeFileSync(join(root, 'hang-fetch'), '');
    },
    /** Every later fetch starts a child and waits for it. */
    hangFetchInChild(): void {
      writeFileSync(join(root, 'hang-child-fetch'), '');
    },
    /** The process id of that child, once it runs. */
    childId(): number | undefined {
      const file = join(root, 'child.pid');
      const id = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;

      return id > 0 ? id : undefined;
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
