import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';

import { createOctokit } from './create-octokit.js';
import { GitHubError } from './github-error.js';
import { GitHubService } from './github.service.js';

import { appEnv, fakeGitHub } from '../../test/helpers/fakeGitHub.js';

let github: ReturnType<typeof fakeGitHub>;
let service: GitHubService;

beforeEach(() => {
  github = fakeGitHub();
  service = new GitHubService(createOctokit(appEnv));
});

afterEach(() => {
  jest.useRealTimers();
  github.restore();
});

const check = () => service.hasWriteAccess('acme/shop', 'octocat');

describe('hasWriteAccess', () => {
  it('asks for the permission of the user in the repository', async () => {
    await check();

    expect(github.requests).toMatchObject([
      { method: 'GET', path: '/repos/acme/shop/collaborators/octocat/permission' },
    ]);
  });

  it.each(['admin', 'write'])('gives true for %s', async (permission) => {
    github.permission = permission;

    await expect(check()).resolves.toBe(true);
  });

  it.each(['read', 'none', 'owner', undefined])('gives false for %s', async (permission) => {
    github.permission = permission;

    await expect(check()).resolves.toBe(false);
  });
});

const refusal = (status: number): Response =>
  new Response('{"message":"Refused"}', {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('hasWriteAccess with a failed request', () => {
  it.each([
    { status: 403, type: GitHubError },
    { status: 404, type: GitHubError },
    { status: 429, type: RetryableError },
    { status: 500, type: RetryableError },
  ])('rejects with $type.name after $status', async ({ status, type }) => {
    github.permissionAnswers.push(refusal(status));

    const result = check();

    await expect(result).rejects.toThrow(type);
    await expect(result).rejects.toThrow(`check write access failed with status ${status}`);
  });
});

describe('hasWriteAccess without an answer', () => {
  it.each([
    // Its own installation: auth-app shares an unfinished token request between instances.
    { name: 'token', installationId: '789', answers: 'tokenAnswers', sent: 'tokenRequests' },
    { name: 'permission', installationId: '456', answers: 'permissionAnswers', sent: 'requests' },
  ] as const)(
    'rejects at 8 seconds, not at 7.9, when the $name request hangs',
    async ({ installationId, answers, sent }) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      service = new GitHubService(
        createOctokit({ ...appEnv, GITHUB_APP_INSTALLATION_ID: installationId })
      );
      github[answers].push('unanswered');
      const rejected = jest.fn();
      void check().catch(rejected);

      // Signing the App's token takes real time, which the fake clock does not wait for.
      while (github[sent].length === 0) {
        await new Promise(setImmediate);
      }

      await jest.advanceTimersByTimeAsync(7900);
      expect(rejected).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(100);
      expect(rejected.mock.calls).toStrictEqual([
        [new RetryableError('check write access got no answer within 8 seconds')],
      ]);
      expect(rejected.mock.calls[0][0]).toBeInstanceOf(RetryableError);
    }
  );
});

describe('the time limit after an answer', () => {
  it.each([
    { name: 'an allowed user', answers: [] },
    { name: 'a failed request', answers: [refusal(500)] },
  ])('leaves no timer running for $name', async ({ answers }) => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    github.permissionAnswers.push(...answers);

    await check().catch(() => undefined);

    expect(github.requests).toHaveLength(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});
