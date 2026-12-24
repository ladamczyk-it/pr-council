import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { SchedulerRegistry } from '@nestjs/schedule';
import request from 'supertest';

import { OrchestratorService } from '#src/council/orchestrator.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

import { appEnv, fakeGitHub } from './helpers/fakeGitHub.js';
import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';

// Its own repository, so that only the cases of this spec are read and deleted.
const repo = 'acme/webhook-draft';

let app: INestApplication;
let database: PrismaService;
let github: ReturnType<typeof fakeGitHub>;
let run: jest.SpiedFunction<OrchestratorService['run']>;

beforeAll(() => {
  database = new PrismaService();
});

beforeEach(async () => {
  // The startup sweep runs every queued case, so one left by another spec would show up in `run`.
  await database.case.deleteMany();
  github = fakeGitHub();
  app = await getApp();
  await app.get(SchedulerRegistry).getCronJob('retry-sweeper').stop();
  // Stubbed, so that a taken case stays running.
  run = jest.spyOn(app.get(OrchestratorService), 'run').mockResolvedValue(undefined);
});

afterEach(async () => {
  await database.case.deleteMany({ where: { repo } });
  await app.close();
  github.restore();
  jest.restoreAllMocks();
});

afterAll(async () => {
  await database.$disconnect();
});

interface Overrides {
  action?: string;
  changes?: object;
  repo?: string;
  pullRequest?: object;
  headSha?: string;
}

const event = (overrides: Overrides = {}) => ({
  action: overrides.action ?? 'opened',
  changes: overrides.changes,
  installation: { id: 456 },
  repository: { full_name: overrides.repo ?? repo },
  pull_request: {
    number: 7,
    title: 'Add a cart',
    body: 'Adds a cart.',
    draft: false,
    updated_at: '2026-12-24T10:00:00Z',
    user: { login: 'octocat', type: 'User' },
    base: { ref: 'main', sha: 'a'.repeat(40) },
    head: { ref: 'cart', sha: overrides.headSha ?? 'b'.repeat(40) },
    ...overrides.pullRequest,
  },
});

const deliver = (payload: object) => {
  const body = JSON.stringify(payload);
  const signature = createHmac('sha256', appEnv.GITHUB_WEBHOOK_SECRET).update(body).digest('hex');

  return request(app.getHttpServer())
    .post('/webhooks/github')
    .set({
      'content-type': 'application/json',
      'x-github-event': 'pull_request',
      'x-hub-signature-256': `sha256=${signature}`,
    })
    .send(body);
};

const cases = () => database.case.findMany({ where: { repo }, orderBy: { id: 'asc' } });

const runIds = () => run.mock.calls.map(([id]) => id);

/** Long enough for a queued case to be run, if one were. */
const settle = () => sleep(300);

const newCommit = 'c'.repeat(40);
const later = '2026-12-24T10:05:00Z';

const draft = (overrides: Overrides = {}) =>
  event({
    action: 'synchronize',
    ...overrides,
    pullRequest: { draft: true, updated_at: later, ...overrides.pullRequest },
  });

describe('a draft event of another commit or base', () => {
  const newBase = { base: { ref: 'develop', sha: 'a'.repeat(40) } };

  it.each([
    ['a new commit', { headSha: newCommit }],
    [
      'a new base',
      { action: 'edited', changes: { base: { ref: { from: 'main' } } }, pullRequest: newBase },
    ],
  ])('with %s supersedes the running case and runs nothing', async (_case, overrides) => {
    await deliver(event());
    await settle();

    const response = await deliver(draft(overrides));
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored: 'the pull request is a draft' });
    const [only, ...others] = await cases();
    expect(only.status).toBe('SUPERSEDED');
    expect(others).toStrictEqual([]);
    expect(runIds()).toStrictEqual([only.id]);
  });
});

describe('a draft event of the same commit and base', () => {
  it('leaves the running case running', async () => {
    await deliver(event());
    await settle();

    await deliver(draft());

    await expect(cases()).resolves.toMatchObject([
      { status: 'IN_PROGRESS', prUpdatedAt: new Date(later) },
    ]);
  });
});

describe('a draft event older than one already handled', () => {
  it('changes nothing', async () => {
    await deliver(event({ pullRequest: { updated_at: later } }));
    await settle();
    const before = await cases();

    const response = await deliver(
      draft({ headSha: newCommit, pullRequest: { updated_at: '2026-12-24T10:00:00Z' } })
    );

    expect(response.body).toStrictEqual({ ignored: 'the pull request is a draft' });
    expect(before).toMatchObject([{ status: 'IN_PROGRESS' }]);
    await expect(cases()).resolves.toStrictEqual(before);
  });
});

describe('after a draft push', () => {
  beforeEach(async () => {
    await deliver(event());
    await settle();
    await deliver(draft({ headSha: newCommit }));
  });

  it('gets no case from a late redelivery of the old commit', async () => {
    const response = await deliver(event());
    await settle();

    expect(response.body).toStrictEqual({
      ignored: 'a newer event of this pull request was already handled',
    });
    const [only, ...others] = await cases();
    expect(others).toStrictEqual([]);
    expect(runIds()).toStrictEqual([only.id]);
  });

  it('gets a case for the new commit when it is ready for review', async () => {
    const response = await deliver(
      event({
        action: 'ready_for_review',
        headSha: newCommit,
        pullRequest: { updated_at: '2026-12-24T10:10:00Z' },
      })
    );
    await settle();

    const [first, second] = await cases();
    expect(response.body).toStrictEqual({ caseId: second.id });
    expect(second.headSha).toBe(newCommit);
    expect(runIds()).toStrictEqual([first.id, second.id]);
  });
});
