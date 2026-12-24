import { readPullRequestEvent } from './pull-request-event.dto.js';

const body = (pullRequest: object = {}, rest: object = {}) => ({
  action: 'opened',
  repository: { full_name: 'acme/shop' },
  pull_request: {
    number: 7,
    title: 'Add a cart',
    body: 'Adds a cart.',
    draft: false,
    updated_at: '2026-12-24T10:00:00Z',
    user: { login: 'octocat', type: 'User' },
    base: { ref: 'main', sha: 'a'.repeat(40) },
    head: { ref: 'cart', sha: 'b'.repeat(40) },
    ...pullRequest,
  },
  ...rest,
});

const sha = 'a'.repeat(40);

describe('readPullRequestEvent', () => {
  it('reads the fields of an event', async () => {
    await expect(readPullRequestEvent(body())).resolves.toMatchObject({
      action: 'opened',
      isBaseChanged: false,
      isDraft: false,
      authorLogin: 'octocat',
      authorType: 'User',
      repo: 'acme/shop',
      prNumber: 7,
      baseRef: 'main',
      headRef: 'cart',
      baseSha: sha,
      headSha: 'b'.repeat(40),
      prTitle: 'Add a cart',
      prBody: 'Adds a cart.',
      prUpdatedAt: new Date('2026-12-24T10:00:00Z'),
    });
  });

  it('accepts a null user, an empty title and the largest number', async () => {
    const event = body({ user: null, title: '', number: 2147483647 });

    await expect(readPullRequestEvent(event)).resolves.toMatchObject({
      authorLogin: null,
      authorType: null,
    });
  });

  it.each([
    ['action', body({}, { action: 1 })],
    ['isDraft', body({ draft: 'false' })],
    ['authorLogin', body({ user: { login: '', type: 'User' } })],
    ['authorLogin', body({ user: { login: null, type: null } })],
    ['authorLogin', body({ user: undefined })],
    ['authorType', body({ user: { login: 'octocat', type: '' } })],
    ['repo', body({}, { repository: { full_name: 'acme/..' } })],
    ['repo', body({}, { repository: { full_name: '../shop' } })],
    ['repo', body({}, { repository: { full_name: 'acme/shop/x' } })],
    ['prNumber', body({ number: 0 })],
    ['prNumber', body({ number: 2147483648 })],
    ['prNumber', body({ number: '7' })],
    ['baseRef', body({ base: { ref: '', sha } })],
    ['headRef', body({ head: { ref: '', sha } })],
    ['baseSha', body({ base: { ref: 'main', sha: 'A'.repeat(40) } })],
    ['headSha', body({ head: { ref: 'cart', sha: 'a'.repeat(39) } })],
    ['prTitle', body({ title: null })],
    ['prBody', body({ body: undefined })],
    ['prUpdatedAt', body({ updated_at: null })],
    ['prUpdatedAt', body({ updated_at: undefined })],
    ['prUpdatedAt', body({ updated_at: '2026-12-24' })],
  ])('refuses a bad %s', async (field, event) => {
    await expect(readPullRequestEvent(event)).rejects.toThrow(`${field}: `);
  });

  it.each([undefined, null, 'text'])('refuses the body %p', async (event) => {
    await expect(readPullRequestEvent(event)).rejects.toThrow('PullRequestEventDto:');
  });
});
