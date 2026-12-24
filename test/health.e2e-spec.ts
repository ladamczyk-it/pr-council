import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import request from 'supertest';

import { fakeCli, type FakeCli } from './helpers/fakeCli.js';
import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';

const originalPath = process.env.PATH;
let app: INestApplication<App>;
let directories: string[] = [];

// PATH holds only the fakes and node, so no real CLI can be found.
const installClis = (...clis: FakeCli[]) => {
  const nodeDirectory = mkdtempSync(join(tmpdir(), 'node-only-'));
  symlinkSync(process.execPath, join(nodeDirectory, 'node'));
  directories = [nodeDirectory, ...clis.map((cli) => cli.directory)];
  process.env.PATH = directories.join(delimiter);
};

// A new app per test, because CLI results are remembered for a minute.
beforeEach(async () => {
  app = await getApp();
  await app.get(SchedulerRegistry).getCronJob('retry-sweeper').stop();
});

afterEach(async () => {
  await app.close();
  process.env.PATH = originalPath;
  jest.restoreAllMocks();
  directories.forEach((directory) => rmSync(directory, { recursive: true, force: true }));
});

describe('GET /health', () => {
  it('answers 200 with every check ok when both CLIs work', async () => {
    installClis(fakeCli('claude'), fakeCli('agy'));

    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toStrictEqual({
      status: 'ok',
      checks: { database: 'ok', claude: 'ok', agy: 'ok' },
    });
  });

  it('answers 503 with the report as the whole body when agy is missing', async () => {
    installClis(fakeCli('claude'));
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(503);
    expect(response.body).toStrictEqual({
      status: 'failed',
      checks: { database: 'ok', claude: 'ok', agy: 'failed' },
    });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('agy'));
  });

  it('answers 503 in under 6 s when both CLIs ignore SIGTERM', async () => {
    const claude = fakeCli('claude', { ignoresSigterm: true });
    const agy = fakeCli('agy', { ignoresSigterm: true });
    installClis(claude, agy);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const startedAt = Date.now();

    const response = await request(app.getHttpServer()).get('/health');

    expect(Date.now() - startedAt).toBeLessThan(6000);
    expect(response.status).toBe(503);
    // SIGKILL would otherwise come 5 s later and keep jest running.
    [claude, agy].forEach((cli) => process.kill(cli.readRecording().pid, 'SIGKILL'));
  }, 20_000);
});
