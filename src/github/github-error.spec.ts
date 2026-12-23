import { jest } from '@jest/globals';
import { RetryableError } from '#src/common/retryable-error.js';
import { GitHubError, toCouncilError } from '#src/github/github-error.js';

const httpError = (status: number, message: string, headers: Record<string, string> = {}) =>
  Object.assign(new Error(message), {
    status,
    response: { headers, data: { message } },
  });

describe('toCouncilError with a status', () => {
  it.each([
    ['5xx', httpError(503, 'Service Unavailable')],
    ['429', httpError(429, 'Too Many Requests')],
    ['403 with retry-after', httpError(403, 'Forbidden', { 'retry-after': '60' })],
    ['422 about a pending review', httpError(422, 'User can only have one pending review')],
  ])('retries %s', (_row, error) => {
    expect(toCouncilError('post comment', error)).toBeInstanceOf(RetryableError);
  });

  it.each([
    ['any other 403', 403, 'Resource not accessible by integration', 'refused'],
    ['404', 404, 'Not Found', 'missing'],
    ['any other 422', 422, 'Validation Failed', 'invalid'],
    ['401', 401, 'Bad credentials', undefined],
  ])('fails for good on %s', (_row, status, message, reason) => {
    const result = toCouncilError('post comment', httpError(status, message));

    expect(result).toBeInstanceOf(GitHubError);
    expect((result as GitHubError).reason).toBe(reason);
  });
});

const graphqlError = (...errors: { type?: string; message?: string }[]) =>
  Object.assign(new Error('Request failed'), {
    errors: errors.map((error) => ({ message: 'Something went wrong', ...error })),
    headers: {},
  });

describe('toCouncilError with GraphQL errors', () => {
  it.each([
    ['RATE_LIMITED', graphqlError({ type: 'RATE_LIMITED' })],
    [
      'a rate limit message',
      graphqlError({ type: 'FORBIDDEN', message: 'API rate limit exceeded' }),
    ],
    ['an error without a type', graphqlError({ type: 'FORBIDDEN' }, {})],
    ['an unknown type', graphqlError({ type: 'INTERNAL' })],
  ])('retries %s', (_row, error) => {
    expect(toCouncilError('resolve thread', error)).toBeInstanceOf(RetryableError);
  });

  it.each([
    ['FORBIDDEN', ['FORBIDDEN'], 'refused'],
    ['INSUFFICIENT_SCOPES', ['INSUFFICIENT_SCOPES'], 'refused'],
    ['NOT_FOUND', ['NOT_FOUND', 'UNPROCESSABLE'], 'missing'],
    ['only UNPROCESSABLE', ['UNPROCESSABLE', 'UNPROCESSABLE'], 'invalid'],
  ])('fails for good on %s', (_row, types, reason) => {
    const error = graphqlError(...types.map((type) => ({ type })));

    const result = toCouncilError('resolve thread', error);

    expect(result).toBeInstanceOf(GitHubError);
    expect((result as GitHubError).reason).toBe(reason);
  });
});

describe('toCouncilError with mixed GraphQL types', () => {
  it('refuses FORBIDDEN together with NOT_FOUND', () => {
    const error = graphqlError({ type: 'NOT_FOUND' }, { type: 'FORBIDDEN' });

    const result = toCouncilError('resolve thread', error);

    expect((result as GitHubError).reason).toBe('refused');
  });

  it('retries FORBIDDEN together with an unknown type', () => {
    const error = graphqlError({ type: 'FORBIDDEN' }, { type: 'SERVICE_UNAVAILABLE' });

    expect(toCouncilError('resolve thread', error)).toBeInstanceOf(RetryableError);
  });
});

describe('toCouncilError with any other error', () => {
  it.each([
    ['a RetryableError', new RetryableError('claude failed')],
    ['a plain Error', new Error('boom')],
  ])('returns %s unchanged', (_name, error) => {
    expect(toCouncilError('post comment', error)).toBe(error);
  });
});

describe('toCouncilError retryAt', () => {
  const now = new Date('2026-12-23T10:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers({ now });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const retryAtFor = (headers: Record<string, string>) =>
    (toCouncilError('post comment', httpError(429, 'Too Many Requests', headers)) as RetryableError)
      .retryAt;

  it('is retry-after seconds from now, even with x-ratelimit-reset present', () => {
    const headers = {
      'retry-after': '60',
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': '1766480000',
    };

    expect(retryAtFor(headers)).toStrictEqual(new Date('2026-12-23T10:01:00.000Z'));
  });

  it('is the x-ratelimit-reset time when no requests remain', () => {
    const headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1766480000' };

    expect(retryAtFor(headers)).toStrictEqual(new Date(1766480000000));
  });

  it('is absent for a non-numeric retry-after with no other header', () => {
    expect(retryAtFor({ 'retry-after': 'soon' })).toBeUndefined();
  });
});

describe('toCouncilError secrecy', () => {
  const token = 'ghs_secretToken123';
  const comment = 'the whole comment body';
  const request = { body: JSON.stringify({ body: comment }) };
  const cause = new TypeError(`Headers.append: "token ${token}" is an invalid header value.`);

  it.each([
    [
      'without a response',
      Object.assign(new Error(cause.message), { status: 500, request, cause }),
    ],
    ['with a response', Object.assign(httpError(422, 'Validation Failed'), { request, cause })],
    ['from GraphQL', Object.assign(graphqlError({ type: 'NOT_FOUND' }), { request, cause })],
  ])('leaks neither the token nor the comment %s', (_name, error) => {
    const result = toCouncilError('post comment', error);
    const exposed = [
      result.message,
      result.stack,
      JSON.stringify(result),
      ...Object.getOwnPropertyNames(result).map((key) => JSON.stringify(Reflect.get(result, key))),
    ].join('\n');

    expect(exposed).not.toContain(token);
    expect(exposed).not.toContain(comment);
    expect(result.cause).toBeUndefined();
  });
});

describe('toCouncilError without a response', () => {
  it('names the deepest cause code, never its text', () => {
    const socket = Object.assign(new Error('read failed for secret text'), { code: 'ECONNRESET' });
    const fetchError = new TypeError('fetch failed', { cause: socket });
    const error = Object.assign(new Error('fetch failed'), { status: 500, cause: fetchError });

    const { message } = toCouncilError('post comment', error);

    expect(message).toContain('ECONNRESET');
    expect(message).not.toContain('secret text');
  });
});

describe('toCouncilError contract edges', () => {
  it.each([
    ['no remaining requests', httpError(403, 'Forbidden', { 'x-ratelimit-remaining': '0' })],
    ['a rate limit message', httpError(403, 'You have exceeded a secondary rate limit')],
  ])('retries a 403 with %s', (_name, error) => {
    expect(toCouncilError('post comment', error)).toBeInstanceOf(RetryableError);
  });

  it('takes retryAt from the headers of a GraphQL error', () => {
    const error = Object.assign(graphqlError({ type: 'RATE_LIMITED' }), {
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1766480000' },
    });

    const result = toCouncilError('resolve thread', error) as RetryableError;

    expect(result.retryAt).toStrictEqual(new Date(1766480000000));
  });

  it('puts the operation, status and response message in the message', () => {
    const { message } = toCouncilError('post comment', httpError(404, 'Not Found'));

    expect(message).toBe('post comment failed with status 404: Not Found');
  });
});
