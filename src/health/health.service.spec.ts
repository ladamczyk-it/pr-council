import { rmSync, symlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';

import type { CouncilConfig } from '#src/config/council-config.dto.js';
import type { PrismaService } from '#src/prisma/prisma.service.js';

import { fakeCli, type FakeCli } from '../../test/helpers/fakeCli.js';

import { HealthService } from './health.service.js';

type Engine = 'claude' | 'agy';
type Behaviour = Parameters<typeof fakeCli>[1];

const originalEnv = process.env;
let directories: string[];
let queryRaw: jest.Mock<() => Promise<unknown>>;

// PATH holds only the fakes and node, so no real CLI can be found.
const installClis = (behaviours: Partial<Record<Engine, Behaviour>>) => {
  const nodeDirectory = mkdtempSync(join(tmpdir(), 'node-only-'));
  symlinkSync(process.execPath, join(nodeDirectory, 'node'));
  const clis = Object.fromEntries(
    Object.entries(behaviours).map(([binary, behaviour]) => [
      binary,
      fakeCli(binary as Engine, behaviour),
    ])
  ) as Record<Engine, FakeCli>;
  directories = [nodeDirectory, ...Object.values<FakeCli>(clis).map((cli) => cli.directory)];
  process.env.PATH = directories.join(delimiter);

  return clis;
};

const healthService = (engines: [Engine, Engine, Engine] = ['claude', 'agy', 'claude']) => {
  const [prosecutor, attorney, judge] = engines.map((engine) => ({ engine }));

  return new HealthService(
    { $queryRaw: queryRaw } as unknown as PrismaService,
    { roles: { prosecutor, attorney, judge } } as unknown as CouncilConfig
  );
};

beforeEach(() => {
  process.env = { ...originalEnv };
  queryRaw = jest.fn<() => Promise<unknown>>().mockResolvedValue([{ 1: 1 }]);
});

afterEach(() => {
  process.env = originalEnv;
  jest.restoreAllMocks();
  directories.forEach((directory) => rmSync(directory, { recursive: true, force: true }));
});

describe('HealthService.check', () => {
  it('reports every check as ok when everything works', async () => {
    installClis({ claude: {}, agy: {} });

    await expect(healthService().check()).resolves.toStrictEqual({
      status: 'ok',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
    });
  });

  it('has no agy key and never starts agy when every role is on claude', async () => {
    const clis = installClis({ claude: {}, agy: {} });

    const report = await healthService(['claude', 'claude', 'claude']).check();

    expect(report.checks).toStrictEqual({ database: 'ok', claude: 'ok' });
    expect(clis.agy.countStarts()).toBe(0);
  });

  it('reports agy and the status as failed when agy is missing', async () => {
    installClis({ claude: {} });
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(healthService().check()).resolves.toStrictEqual({
      status: 'failed',
      checks: { database: 'ok', claude: 'ok', agy: 'failed' },
    });
  });

  it('reports the database as failed when the query rejects', async () => {
    installClis({ claude: {}, agy: {} });
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    queryRaw.mockRejectedValue(new Error('the database is locked'));

    await expect(healthService().check()).resolves.toStrictEqual({
      status: 'failed',
      checks: { database: 'failed', claude: 'ok', agy: 'ok' },
    });
  });

  it('reports the database as failed in under 6 s when the query never settles', async () => {
    installClis({ claude: {}, agy: {} });
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    queryRaw.mockReturnValue(Promise.race([]));
    const startedAt = Date.now();

    const report = await healthService().check();

    expect(Date.now() - startedAt).toBeLessThan(6000);
    expect(report.checks.database).toBe('failed');
  }, 20_000);

  it('reports both CLIs as failed in under 6 s when both hang', async () => {
    const clis = installClis({ claude: { ignoresSigterm: true }, agy: { ignoresSigterm: true } });
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const startedAt = Date.now();

    const report = await healthService().check();

    expect(Date.now() - startedAt).toBeLessThan(6000);
    expect(report.checks).toStrictEqual({ database: 'ok', claude: 'failed', agy: 'failed' });
    // SIGKILL would otherwise come 5 s later and keep jest running.
    Object.values(clis).forEach((cli) => process.kill(cli.readRecording().pid, 'SIGKILL'));
  }, 20_000);

  it('starts each CLI once for two simultaneous calls', async () => {
    const clis = installClis({ claude: {}, agy: {} });
    const health = healthService();

    await Promise.all([health.check(), health.check()]);

    expect(clis.claude.countStarts()).toBe(1);
    expect(clis.agy.countStarts()).toBe(1);
  });

  it('remembers the CLI results for 60,000 ms from the start of the check', async () => {
    const clis = installClis({ claude: {}, agy: {} });
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const health = healthService();
    const first = health.check();
    // The check takes a while; the minute must not start when it ends.
    now.mockReturnValue(1_030_000);
    await first;

    now.mockReturnValue(1_059_999);
    await health.check();

    expect([clis.claude.countStarts(), clis.agy.countStarts()]).toStrictEqual([1, 1]);

    now.mockReturnValue(1_060_000);
    await health.check();

    expect([clis.claude.countStarts(), clis.agy.countStarts()]).toStrictEqual([2, 2]);
  });

  it('remembers a failed CLI result within the minute', async () => {
    const clis = installClis({ claude: { exitCode: 1 }, agy: {} });
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const health = healthService();
    await health.check();

    const second = await health.check();

    expect(second.checks.claude).toBe('failed');
    expect(clis.claude.countStarts()).toBe(1);
    expect(clis.agy.countStarts()).toBe(1);
  });

  it('queries the database on every call', async () => {
    installClis({ claude: {}, agy: {} });
    const health = healthService();

    await health.check();
    await health.check();

    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('logs a failed CLI once for two calls within a minute', async () => {
    installClis({ claude: { exitCode: 3 }, agy: {} });
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const health = healthService();

    await health.check();
    await health.check();

    expect(logged.mock.calls).toStrictEqual([
      ['claude check failed: claude --version exited with code 3'],
    ]);
  });

  it('keeps what a failing CLI printed out of the report and the log', async () => {
    const printed = { stdout: 'token-on-stdout', stderr: 'token-on-stderr', exitCode: 1 };
    installClis({ claude: printed, agy: {} });
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const report = await healthService().check();

    expect(logged).toHaveBeenCalled();
    expect(JSON.stringify([report, logged.mock.calls])).not.toMatch(/token-on-std/u);
  });

  it('logs the check name and the error message of a failed database query', async () => {
    installClis({ claude: {}, agy: {} });
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    queryRaw.mockRejectedValue(new Error('the database is locked'));

    await healthService().check();

    expect(logged.mock.calls).toStrictEqual([['database check failed: the database is locked']]);
  });
});
