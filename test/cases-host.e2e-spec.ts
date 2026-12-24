import { setTimeout as sleep } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { SchedulerRegistry } from '@nestjs/schedule';
import request from 'supertest';

import { OrchestratorService } from '#src/council/orchestrator.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

import { sign } from './helpers/fakeGitHub.js';
import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';

const repo = 'acme/host-guard';

let app: INestApplication;
let run: jest.SpiedFunction<OrchestratorService['run']>;
let caseId: number;

beforeAll(async () => {
  app = await getApp();
  await app.get(SchedulerRegistry).getCronJob('retry-sweeper').stop();
  run = jest.spyOn(app.get(OrchestratorService), 'run');
  ({ id: caseId } = await app.get(PrismaService).case.create({
    data: {
      repo,
      prNumber: 1,
      status: 'FAILED_PERMANENT',
      baseSha: 'a',
      headSha: 'b',
      headRef: 'feature',
      prTitle: 'Title',
    },
  }));
});

afterAll(async () => {
  await app.get(PrismaService).case.deleteMany({ where: { repo } });
  await app.close();
});

const rowOfCase = () => app.get(PrismaService).case.findUniqueOrThrow({ where: { id: caseId } });

describe('the case routes asked for under a foreign Host', () => {
  it('answer 403 to the list', async () => {
    const response = await request(app.getHttpServer())
      .get('/cases')
      .set('Host', 'evil.example:3000');

    expect(response.status).toBe(403);
  });

  it('answer 403 to one case', async () => {
    const response = await request(app.getHttpServer())
      .get(`/cases/${caseId}`)
      .set('Host', 'evil.example:3000');

    expect(response.status).toBe(403);
  });

  it('answer 403 to a retry, leaving the case unchanged and not run', async () => {
    const before = await rowOfCase();

    const response = await request(app.getHttpServer())
      .post(`/cases/${caseId}/retry`)
      .set('Host', 'evil.example:3000');

    expect(response.status).toBe(403);
    // Long enough for a queued run to start, if one were.
    await sleep(500);
    await expect(rowOfCase()).resolves.toStrictEqual(before);
    expect(run).not.toHaveBeenCalled();
  });
});

const listUnder = (headers: Record<string, string>) =>
  request(app.getHttpServer()).get('/cases').set(headers);

describe('the case list asked for under a name that only looks local', () => {
  it.each(['127.0.0.1.evil.example', 'localhost.evil.example'])(
    'answers 403 to %s',
    async (host) => {
      const response = await listUnder({ Host: host });

      expect(response.status).toBe(403);
    }
  );
});

describe('the case list asked for under a name of this machine', () => {
  it.each(['localhost:3000', '127.0.0.1:4100', '[::1]:3000'])('answers 200 to %s', async (host) => {
    const response = await listUnder({ Host: host });

    expect(response.status).toBe(200);
  });
});

describe('the case list asked for under a foreign Host that claims to be forwarded', () => {
  it('answers 403 although X-Forwarded-Host is localhost', async () => {
    const response = await listUnder({ Host: 'evil.example', 'X-Forwarded-Host': 'localhost' });

    expect(response.status).toBe(403);
  });
});

describe('a webhook delivery under a foreign Host', () => {
  it('is accepted as under any host', async () => {
    const ping = JSON.stringify({ zen: 'Design for failure.', installation: { id: 456 } });

    const response = await request(app.getHttpServer())
      .post('/webhooks/github')
      .set({
        Host: 'proxy.example',
        'content-type': 'application/json',
        'x-github-event': 'ping',
        'x-hub-signature-256': sign(ping),
      })
      .send(ping);

    expect(response.status).toBe(202);
  });
});
