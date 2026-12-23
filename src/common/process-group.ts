import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

/**
 * Watches a child spawned with `detached`, so that nothing it started outlives it.
 * Returns the function that stops the whole group.
 */
export const superviseProcessGroup = (
  child: ChildProcessByStdio<Writable | null, Readable, Readable>
): (() => void) => {
  const { pid } = child;
  let killTimer: NodeJS.Timeout | undefined;
  let drainTimer: NodeJS.Timeout | undefined;

  const signalGroup = (signal: NodeJS.Signals): void => {
    // Without a pid the start failed, and there is no group.
    if (pid === undefined) {
      return;
    }

    try {
      process.kill(-pid, signal);
    } catch {
      // ESRCH: the group is gone already. Rethrowing from a timer would crash the service.
    }
  };

  child.on('exit', () => {
    clearTimeout(killTimer);
    signalGroup('SIGKILL');
    // A child that left the group can hold the pipes open, and 'close' would never come.
    drainTimer = setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
    }, 5000);
  });
  child.on('close', () => {
    clearTimeout(killTimer);
    clearTimeout(drainTimer);
  });

  return () => {
    signalGroup('SIGTERM');
    killTimer ??= setTimeout(() => signalGroup('SIGKILL'), 5000);
  };
};
