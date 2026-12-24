import { setTimeout as sleep } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import request from 'supertest';

import { OrchestratorService } from '#src/council/orchestrator.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

import { appEnv, fakeGitHub, refusal, sign } from './helpers/fakeGitHub.js';
import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';

// Its own repository, so that only the cases of this spec are read and deleted.
const repo = 'acme/webhook';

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
  run = jest.spyOn(app.get(OrchestratorService), 'run');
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

  return request(app.getHttpServer())
    .post('/webhooks/github')
    .set({
      'content-type': 'application/json',
      'x-github-event': 'pull_request',
      'x-hub-signature-256': sign(body),
    })
    .send(body);
};

const cases = () => database.case.findMany({ where: { repo }, orderBy: { id: 'asc' } });

const runIds = () => run.mock.calls.map(([id]) => id);

/** Long enough for a queued case to be run, if one were. */
const settle = () => sleep(300);

describe('an opened pull request', () => {
  it('is answered with the id of a new case, which is run once', async () => {
    const response = await deliver(event());
    await settle();

    const [created] = await cases();
    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ caseId: created.id });
    expect(runIds()).toStrictEqual([created.id]);
  });
});

describe('a new commit on the pull request', () => {
  it('supersedes the running case and runs a new one', async () => {
    await deliver(event());
    await settle();

    const response = await deliver(
      event({
        action: 'synchronize',
        headSha: 'c'.repeat(40),
        pullRequest: { updated_at: '2026-12-24T10:05:00Z' },
      })
    );
    await settle();

    const [first, second] = await cases();
    expect(response.body).toStrictEqual({ caseId: second.id });
    expect(first.status).toBe('SUPERSEDED');
    expect(runIds()).toStrictEqual([first.id, second.id]);
  });
});

describe('an edited pull request', () => {
  it('gets a case when its base branch changed', async () => {
    const response = await deliver(
      event({ action: 'edited', changes: { base: { ref: { from: 'develop' } } } })
    );

    const [created] = await cases();
    expect(response.body).toStrictEqual({ caseId: created.id });
  });

  it('gets no case when only its title changed', async () => {
    const response = await deliver(
      event({ action: 'edited', changes: { title: { from: 'Cart' } } })
    );
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored: 'this action does not start a case' });
    await expect(cases()).resolves.toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
  });
});

describe('an event that does not start a case', () => {
  const user = { login: 'octocat', type: 'User' };

  it.each([
    ['a closed', { action: 'closed' }, 'write', 'this action does not start a case'],
    ['a draft', { pullRequest: { draft: true } }, 'write', 'the pull request is a draft'],
    [
      'a bot',
      { pullRequest: { user: { ...user, type: 'Bot' } } },
      'write',
      'the pull request was opened by a bot',
    ],
    ['a null user', { pullRequest: { user: null } }, 'write', 'the author has no write access'],
    ['an author with read access', {}, 'read', 'the author has no write access'],
  ])('answers %s pull request with its reason', async (_case, overrides, permission, ignored) => {
    github.permission = permission;

    const response = await deliver(event(overrides));
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored });
    await expect(cases()).resolves.toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
  });

  it('does not ask GitHub about a null user', async () => {
    await deliver(event({ pullRequest: { user: null } }));

    expect(github.requests).toStrictEqual([]);
  });
});

describe('with TARGET_EVENTS=opened', () => {
  let targetEvents: { restore: () => void };

  // Before the app is created: getApp copies appEnv over process.env.
  beforeAll(() => {
    targetEvents = jest.replaceProperty(appEnv, 'TARGET_EVENTS', 'opened');
  });

  afterAll(() => {
    targetEvents.restore();
  });

  it('ignores a synchronize event', async () => {
    const response = await deliver(event({ action: 'synchronize' }));
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored: 'this action does not start a case' });
    await expect(cases()).resolves.toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
  });
});

describe('a delivery that is not news', () => {
  it('answers the same delivery twice with: already has a case', async () => {
    await deliver(event());
    await settle();

    const response = await deliver(event());
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({ ignored: 'this commit already has a case' });
    const [only, ...others] = await cases();
    expect(others).toStrictEqual([]);
    expect(runIds()).toStrictEqual([only.id]);
  });

  it('answers a late delivery with: a newer event was already handled', async () => {
    await deliver(event({ pullRequest: { updated_at: '2026-12-24T10:05:00Z' } }));
    await settle();

    const response = await deliver(event({ action: 'synchronize', headSha: 'c'.repeat(40) }));
    await settle();

    expect(response.status).toBe(202);
    expect(response.body).toStrictEqual({
      ignored: 'a newer event of this pull request was already handled',
    });
    const [only, ...others] = await cases();
    expect(others).toStrictEqual([]);
    expect(runIds()).toStrictEqual([only.id]);
  });
});

describe('a pull request without a description', () => {
  it('is saved with an empty one', async () => {
    await deliver(event({ pullRequest: { body: null } }));

    await expect(cases()).resolves.toMatchObject([{ prBody: '' }]);
  });
});

describe('an event with a malformed field', () => {
  it('is refused with 400 and creates no case', async () => {
    const response = await deliver(event({ repo: 'acme/..' }));
    await settle();

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch('repo: ');
    expect(github.requests).toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
    await expect(database.case.findMany({ where: { repo: 'acme/..' } })).resolves.toStrictEqual([]);
  });
});

describe('an access check that GitHub does not answer', () => {
  const unavailable = 'GitHub did not say whether the author has write access';

  it('answers a refusal with 503, no case and one warning', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    github.permissionAnswers.push(refusal(403));

    const response = await deliver(event());
    await settle();

    expect(response.status).toBe(503);
    expect(response.body.message).toBe(unavailable);
    await expect(cases()).resolves.toStrictEqual([]);
    expect(runIds()).toStrictEqual([]);
    expect(warn.mock.calls).toStrictEqual([
      [expect.stringMatching(/^acme\/webhook#7: check write access failed with status 403/)],
    ]);
  });

  it('answers 503 in under 10 seconds and creates no case', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    github.permissionAnswers.push('unanswered');
    const startedAt = Date.now();

    const response = await deliver(event());

    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(response.status).toBe(503);
    expect(response.body.message).toBe(unavailable);
    await expect(cases()).resolves.toStrictEqual([]);
  }, 15_000);
});
