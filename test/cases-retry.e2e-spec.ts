import { setTimeout as sleep } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { SchedulerRegistry } from '@nestjs/schedule';
import request from 'supertest';

import { OrchestratorService } from '#src/council/orchestrator.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';
import type { CaseStatus } from '#generated/prisma/enums.js';

const repo = 'acme/retry-http';

let app: INestApplication;
let run: jest.SpiedFunction<OrchestratorService['run']>;
let lastPrNumber = 0;

beforeAll(async () => {
  app = await getApp();
  await app.get(SchedulerRegistry).getCronJob('retry-sweeper').stop();
  run = jest.spyOn(app.get(OrchestratorService), 'run');
});

afterAll(async () => {
  await app.get(PrismaService).case.deleteMany({ where: { repo } });
  await app.close();
});

const createCase = async (status: CaseStatus = 'FAILED_PERMANENT') => {
  lastPrNumber += 1;
  const { id } = await app.get(PrismaService).case.create({
    data: {
      repo,
      prNumber: lastPrNumber,
      status,
      baseSha: 'a',
      headSha: 'b',
      headRef: 'feature',
      prTitle: 'Title',
    },
  });

  return id;
};

const retry = (id: number | string) => request(app.getHttpServer()).post(`/cases/${id}/retry`);

/** How often the case was run, once the queue has had time to start every run. */
const runsOf = async (caseId: number) => {
  // Long enough for a queued run, or a second one, to start.
  await sleep(500);

  return run.mock.calls.filter(([ran]) => ran === caseId).length;
};

describe('POST /cases/:id/retry on a failed case', () => {
  it('answers 202 with the case id and runs the case once', async () => {
    const caseId = await createCase();

    const response = await retry(caseId);

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ caseId });
    await expect(runsOf(caseId)).resolves.toBe(1);
  });
});

describe('POST /cases/:id/retry twice at once', () => {
  it('answers 202 and 409, and runs the case once', async () => {
    const caseId = await createCase();

    const responses = await Promise.all([retry(caseId), retry(caseId)]);

    expect(responses.map(({ status }) => status).toSorted()).toStrictEqual([202, 409]);
    await expect(runsOf(caseId)).resolves.toBe(1);
  });
});

describe('POST /cases/:id/retry on a case that is refused', () => {
  it('answers 409 with the reason as message, and does not run the case', async () => {
    const caseId = await createCase('QUEUED');

    const response = await retry(caseId);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      message: `case ${caseId} is QUEUED; only RETRY_WAIT and FAILED_PERMANENT cases can be retried`,
    });
    await expect(runsOf(caseId)).resolves.toBe(0);
  });
});

describe('POST /cases/:id/retry with an id that names no case', () => {
  it('answers 404 for an unknown id', async () => {
    const response = await retry(2_147_483_647);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ message: 'case 2147483647 is unknown' });
  });

  it('answers 400 for an id that is not a number', async () => {
    const response = await retry('abc');

    expect(response.status).toBe(400);
  });
});
