import { SchedulerRegistry } from '@nestjs/schedule';
import request from 'supertest';

import { PrismaService } from '#src/prisma/prisma.service.js';

import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';
import type { Prisma } from '#generated/prisma/client.js';

// Its own repository and prefix of others, so that only the cases of this spec are deleted.
const repo = 'acme/cases';
const createdAt = new Date('2026-01-02T03:04:05.000Z');
const serialisedCreatedAt = '2026-01-02T03:04:05.000Z';

let app: INestApplication;
let database: PrismaService;

beforeAll(async () => {
  app = await getApp();
  await app.get(SchedulerRegistry).getCronJob('retry-sweeper').stop();
  database = app.get(PrismaService);
});

afterAll(async () => {
  await database.case.deleteMany({ where: { repo: { startsWith: repo } } });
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
      createdAt: serialisedCreatedAt,
      updatedAt: serialisedCreatedAt,
    });
    const eventBody = (turn: number) => ({
      ...event(turn),
      id: expect.any(Number),
      caseId: id,
      createdAt: serialisedCreatedAt,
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
      createdAt: serialisedCreatedAt,
      updatedAt: serialisedCreatedAt,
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

const list = (query = '') => request(app.getHttpServer()).get(`/cases${query}`);

const idsOf = (response: request.Response): number[] =>
  (response.body as { id: number }[]).map(({ id }) => id);

describe('GET /cases', () => {
  it('answers the cases newest first', async () => {
    const older = await createCase();
    const newer = await createCase();

    const response = await list();

    expect(response.status).toBe(200);
    expect(idsOf(response).slice(0, 2)).toStrictEqual([newer.id, older.id]);
  });
});

describe('GET /cases of a repository with 51 cases', () => {
  it('answers 50 of them when no limit is given', async () => {
    const crowded = `${repo}-crowded`;
    for (let prNumber = 1; prNumber <= 51; prNumber += 1) {
      await createCase({ repo: crowded, prNumber });
    }

    const response = await list(`?repo=${crowded}`);

    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(50);
  });
});

describe('GET /cases?repo', () => {
  it('answers only the cases of that repository', async () => {
    const here = await createCase({ repo: `${repo}-here` });
    await createCase({ repo: `${repo}-there` });

    const response = await list(`?repo=${repo}-here`);

    expect(idsOf(response)).toStrictEqual([here.id]);
  });
});

describe('GET /cases?status', () => {
  it('answers only the cases of that status', async () => {
    const statuses = `${repo}-statuses`;
    const superseded = await createCase({ repo: statuses, status: 'SUPERSEDED' });
    const commented = await createCase({ repo: statuses });

    const response = await list('?status=SUPERSEDED&limit=100');

    expect(idsOf(response)).toContain(superseded.id);
    expect(idsOf(response)).not.toContain(commented.id);
    const answered = response.body as { status: string }[];
    expect([...new Set(answered.map(({ status }) => status))]).toStrictEqual(['SUPERSEDED']);
  });
});

describe('GET /cases?repo&status', () => {
  it('answers only the cases matching both', async () => {
    const here = `${repo}-both-here`;
    const match = await createCase({ repo: here, status: 'SUPERSEDED' });
    await createCase({ repo: here });
    await createCase({ repo: `${repo}-both-there`, status: 'SUPERSEDED' });

    const response = await list(`?repo=${here}&status=SUPERSEDED`);

    expect(idsOf(response)).toStrictEqual([match.id]);
  });
});

describe('GET /cases paged with before', () => {
  it('answers each case once, also when one is created after the first page', async () => {
    const paged = `${repo}-paged`;
    const ids: number[] = [];
    for (let prNumber = 1; prNumber <= 5; prNumber += 1) {
      ids.push((await createCase({ repo: paged, prNumber })).id);
    }
    const page = async (before = '') => idsOf(await list(`?repo=${paged}&limit=2${before}`));

    const first = await page();
    await createCase({ repo: paged, prNumber: 6 });
    const second = await page(`&before=${first.at(-1)}`);
    const third = await page(`&before=${second.at(-1)}`);

    expect([...first, ...second, ...third]).toStrictEqual(ids.toReversed());
  });
});

describe('GET /cases item', () => {
  it('has its lastError, and no prBody, claims or events', async () => {
    const items = `${repo}-items`;
    await createCase({
      repo: items,
      prBody: 'The body',
      lastError: 'the run failed',
      claims: { create: [claim('C1')] },
      events: { create: [event(1)] },
    });

    const response = await list(`?repo=${items}`);

    expect(response.body).toMatchObject([{ lastError: 'the run failed' }]);
    expect(response.body[0]).not.toHaveProperty('prBody');
    expect(response.body[0]).not.toHaveProperty('claims');
    expect(response.body[0]).not.toHaveProperty('events');
  });
});

describe('GET /cases of a case with a GitHub review id', () => {
  it('answers it as exactly that JSON number', async () => {
    const reviewed = `${repo}-reviewed`;
    await createCase({ repo: reviewed, githubReviewId: 3000000000n });

    const response = await list(`?repo=${reviewed}`);

    expect(response.body).toMatchObject([{ githubReviewId: 3000000000 }]);
  });
});

describe('GET /cases of a repository without cases', () => {
  it('answers 200 with an empty array', async () => {
    const response = await list(`?repo=${repo}-none`);

    expect(response.status).toBe(200);
    expect(response.body).toStrictEqual([]);
  });
});

describe('GET /cases with a limit that is not an integer from 1 to 100', () => {
  it.each(['0', '101', '-1', '1.5', 'abc', ''])('answers 400 to "%s"', async (limit) => {
    const response = await list(`?limit=${limit}`);

    expect(response.status).toBe(400);
  });
});

describe('GET /cases with a before that is not a 32-bit positive integer', () => {
  it.each(['0', '-1', '1.5', 'abc', '2147483648'])('answers 400 to "%s"', async (before) => {
    const response = await list(`?before=${before}`);

    expect(response.status).toBe(400);
  });
});

describe('GET /cases with a status or repo that is not one', () => {
  it.each(['status=UNKNOWN', 'status=queued', 'status=', 'repo=acme', 'repo='])(
    'answers 400 to %s',
    async (query) => {
      const response = await list(`?${query}`);

      expect(response.status).toBe(400);
    }
  );
});

describe('GET /cases with a repeated or unknown key', () => {
  it.each(['limit=1&limit=2', 'status=QUEUED&status=QUEUED', 'repo=a/b&repo=a/b', 'page=1'])(
    'answers 400 to %s',
    async (query) => {
      const response = await list(`?${query}`);

      expect(response.status).toBe(400);
    }
  );
});
