import { jest } from '@jest/globals';
import { createOctokit } from './create-octokit.js';

import { appEnv } from '../../test/helpers/fakeGitHub.js';

const realFetch = globalThis.fetch;
const fetchStub = jest.fn<typeof fetch>();

const respondWith = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  fetchStub.mockReset();
  fetchStub.mockImplementation((input) =>
    Promise.resolve(
      (input as string).endsWith('/access_tokens')
        ? respondWith(
            { token: 'ghs_installation', expires_at: '2999-01-01T00:00:00Z', permissions: {} },
            201
          )
        : respondWith({})
    )
  );
  globalThis.fetch = fetchStub;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const sendRequest = (env: NodeJS.ProcessEnv) =>
  createOctokit(env).request('GET /repos/{owner}/{repo}', { owner: 'acme', repo: 'shop' });

const sentRequests = () =>
  fetchStub.mock.calls.map(([input, init]) => ({
    url: input as string,
    authorization: (init as { headers: Record<string, string> }).headers.authorization,
  }));

describe('createOctokit with a GitHub App', () => {
  it('asks for an installation token and then uses it', async () => {
    await sendRequest(appEnv);

    const [tokenRequest, repoRequest] = sentRequests();

    expect(tokenRequest.url).toBe('https://api.github.com/app/installations/456/access_tokens');
    expect(repoRequest).toStrictEqual({
      url: 'https://api.github.com/repos/acme/shop',
      authorization: 'token ghs_installation',
    });
  });
});

describe('createOctokit with an escaped key', () => {
  it('accepts newlines written as \\n', async () => {
    const escapedKey = appEnv.GITHUB_APP_PRIVATE_KEY.replaceAll('\n', '\\n');

    await sendRequest({ ...appEnv, GITHUB_APP_PRIVATE_KEY: escapedKey });

    expect(sentRequests()[1].authorization).toBe('token ghs_installation');
  });
});

const thrownMessage = (env: NodeJS.ProcessEnv): string => {
  try {
    createOctokit(env);
  } catch (error) {
    return (error as Error).message;
  }

  return 'nothing thrown';
};

describe('createOctokit with an unusable App value', () => {
  it.each([
    ['GITHUB_APP_PRIVATE_KEY', 'not-a-private-key'],
    ['GITHUB_APP_INSTALLATION_ID', 'abc'],
  ])('refuses a bad %s without quoting it', (name, value) => {
    const message = thrownMessage({ ...appEnv, [name]: value });

    expect(message).toContain(name);
    expect(message).not.toContain(value);
  });
});

describe('createOctokit with a missing value', () => {
  it('names the App variables that are missing', () => {
    const message = thrownMessage({ GITHUB_APP_ID: '123' });

    expect(message).toContain('GITHUB_APP_PRIVATE_KEY');
    expect(message).toContain('GITHUB_APP_INSTALLATION_ID');
    expect(message).not.toContain('GITHUB_APP_ID');
  });
});

describe('createOctokit with no login', () => {
  const emptyEnv = {
    GITHUB_APP_ID: '',
    GITHUB_APP_PRIVATE_KEY: '',
    GITHUB_APP_INSTALLATION_ID: '',
  };

  it.each([
    ['nothing set', {}],
    ['every variable empty', emptyEnv],
    ['only a personal token', { GITHUB_TOKEN: 'ghp_personal' }],
  ])('names every App variable with %s', (_name, env) => {
    const message = thrownMessage(env);

    for (const name of Object.keys(emptyEnv)) {
      expect(message).toContain(name);
    }
  });
});

describe('createOctokit requests', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('gives every request, the token request included, its own 30 second signal', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');

    await sendRequest(appEnv);

    expect(timeout.mock.calls).toStrictEqual([[30_000], [30_000]]);
    expect(fetchStub.mock.calls.map(([, init]) => init?.signal)).toStrictEqual(
      timeout.mock.results.map((result) => result.value)
    );
  });

  it('writes nothing to the console', async () => {
    const spies = (['debug', 'info', 'log'] as const).map((method) =>
      jest.spyOn(console, method).mockReturnValue(undefined)
    );

    await sendRequest(appEnv);

    expect(spies.flatMap((spy) => spy.mock.calls)).toStrictEqual([]);
  });
});
