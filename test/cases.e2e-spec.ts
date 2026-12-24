import { SchedulerRegistry } from '@nestjs/schedule';
import request from 'supertest';

import { PrismaService } from '#src/prisma/prisma.service.js';

import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';
import type { Prisma } from '#generated/prisma/client.js';

// Its own repository, so that only the cases of this spec are deleted.
const repo = 'acme/cases';
const createdAt = new Date('2026-01-02T03:04:05.000Z');
const at = '2026-01-02T03:04:05.000Z';

let app: INestApplication;
let database: PrismaService;

beforeAll(async () => {
  app = await getApp();
  await app.get(SchedulerRegistry).getCronJob('retry-sweeper').stop();
  database = app.get(PrismaService);
});

afterAll(async () => {
  await database.case.deleteMany({ where: { repo } });
  await app.close();
});

// Over by default, so that no sweep takes the case and changes the row.
const createCase = (overrides: Partial<Prisma.CaseCreateInput> = {}) =>
  database.case.create({
    data: {
      repo,
      prNumber: 1,
      baseSha: 'a',
      headSha: 'b',
      headRef: 'feature',
      prTitle: 'Title',
      status: 'RESOLVED_COMMENTED',
      createdAt,
      updatedAt: createdAt,
      ...overrides,
    },
  });

const claim = (code: string) => ({
  code,
  filePath: 'src/cart.ts',
  severity: 'NIT',
  title: `Title of ${code}`,
  objection: `Objection of ${code}`,
  createdAt,
  updatedAt: createdAt,
});

const event = (turn: number) => ({
  turn,
  role: 'PROSECUTOR' as const,
  payload: { turn },
  createdAt,
});

const get = (id: number | string) => request(app.getHttpServer()).get(`/cases/${id}`);

describe('GET /cases/:id', () => {
  it('answers 200 with the case, its claims by id and its events by turn', async () => {
    const { id } = await createCase({
      prBody: 'The body',
      claims: { create: [claim('C2'), claim('C1')] },
      events: { create: [event(2), event(1)] },
    });
    const claimBody = (code: string) => ({
      ...claim(code),
      id: expect.any(Number),
      caseId: id,
      startLine: null,
      endLine: null,
      subjectType: 'line',
      status: 'OPEN',
      defenseText: null,
      defenseCitation: null,
      proposedSeverity: null,
      judgeRationale: null,
      githubRootCommentId: null,
      githubThreadId: null,
      isThreadResolved: false,
      createdAt: at,
      updatedAt: at,
    });
    const eventBody = (turn: number) => ({
      ...event(turn),
      id: expect.any(Number),
      caseId: id,
      createdAt: at,
    });

    const response = await get(id);

    expect(response.status).toBe(200);
    expect(response.body).toStrictEqual({
      id,
      repo,
      prNumber: 1,
      baseSha: 'a',
      baseRef: '',
      headSha: 'b',
      headRef: 'feature',
      prTitle: 'Title',
      prBody: 'The body',
      status: 'RESOLVED_COMMENTED',
      currentTurn: 0,
      nextRole: 'PROSECUTOR',
      verdictSource: null,
      retryCount: 0,
      nextRetryAt: null,
      lastError: null,
      lockedAt: null,
      githubReviewId: null,
      createdAt: at,
      updatedAt: at,
      resolvedAt: null,
      prUpdatedAt: null,
      claims: [claimBody('C2'), claimBody('C1')],
      events: [eventBody(1), eventBody(2)],
    });
  });
});

describe('GET /cases/:id of a case with GitHub ids', () => {
  it('answers them as exactly those JSON numbers', async () => {
    const { id } = await createCase({
      githubReviewId: 3000000000n,
      claims: { create: [{ ...claim('C1'), githubRootCommentId: 3000000001n }] },
    });

    const response = await get(id);

    expect(response.body).toMatchObject({
      githubReviewId: 3000000000,
      claims: [{ githubRootCommentId: 3000000001 }],
    });
  });
});

describe('GET /cases/:id of a case without GitHub ids', () => {
  it('answers null in their fields', async () => {
    const { id } = await createCase({ claims: { create: [claim('C1')] } });

    const response = await get(id);

    expect(response.body).toMatchObject({
      githubReviewId: null,
      claims: [{ githubRootCommentId: null }],
    });
  });
});

describe('GET /cases/:id of an id no case has', () => {
  it('answers 404 naming the id', async () => {
    const response = await get(2147483647);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ message: 'case 2147483647 is unknown' });
  });
});

describe('GET /cases/:id with an id that is not a 32-bit positive integer', () => {
  it.each(['0', '-1', '1.5', 'abc', '2147483648'])('answers 400 to %s', async (id) => {
    const response = await get(id);

    expect(response.status).toBe(400);
  });
});

describe('GET /cases/:id with an Origin header', () => {
  it('answers without Access-Control-Allow-Origin', async () => {
    const { id } = await createCase();

    const response = await get(id).set('Origin', 'https://elsewhere.example');

    expect(response.status).toBe(200);
    expect(response.headers).not.toHaveProperty('access-control-allow-origin');
  });
});
