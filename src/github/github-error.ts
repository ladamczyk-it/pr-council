import { RetryableError } from '#src/common/retryable-error.js';

type Reason = 'refused' | 'missing' | 'invalid';

export class GitHubError extends Error {
  readonly reason?: Reason;

  constructor(message: string, reason?: Reason) {
    super(message);
    this.reason = reason;
  }
}

interface StatusError {
  status: number;
  message: string;
  response?: { headers: Record<string, unknown>; data?: { message?: string } };
}

const rateLimitText = /rate limit/i;

const hasNoRequestsLeft = (headers: Record<string, unknown> = {}): boolean =>
  String(headers['x-ratelimit-remaining']) === '0';

const isRateLimited = ({ status, message, response }: StatusError): boolean =>
  status === 403 &&
  (response?.headers['retry-after'] !== undefined ||
    hasNoRequestsLeft(response?.headers) ||
    rateLimitText.test(message));

const isTransient = (error: StatusError): boolean =>
  error.status >= 500 ||
  error.status === 429 ||
  isRateLimited(error) ||
  (error.status === 422 && /pending review/i.test(error.message));

const reasonsByStatus: Partial<Record<number, Reason>> = {
  403: 'refused',
  404: 'missing',
  422: 'invalid',
};

const retryAtFrom = (headers: Record<string, unknown> = {}): Date | undefined => {
  const retryAfter = Number(headers['retry-after'] ?? Number.NaN);

  if (Number.isFinite(retryAfter)) {
    return new Date(Date.now() + retryAfter * 1000);
  }

  const reset = Number(headers['x-ratelimit-reset'] ?? Number.NaN);

  return hasNoRequestsLeft(headers) && Number.isFinite(reset) ? new Date(reset * 1000) : undefined;
};

// Only the code or name: the text of a transport error can quote the token.
const deepestCauseLabel = (error: unknown): string => {
  const { cause, code, name } = (error ?? {}) as { cause?: unknown; code?: unknown; name?: string };

  if (cause) {
    return deepestCauseLabel(cause);
  }

  // A DOMException's `code` is a number that says less than its name.
  return typeof code === 'string' ? code : (name ?? 'unknown error');
};

const fromStatusError = (operation: string, error: StatusError): Error => {
  const detail = error.response ? error.response.data?.message : deepestCauseLabel(error);
  const message = `${operation} failed with status ${error.status}: ${detail ?? 'no message'}`;

  return isTransient(error)
    ? new RetryableError(message, { retryAt: retryAtFrom(error.response?.headers) })
    : new GitHubError(message, reasonsByStatus[error.status]);
};

interface GraphqlError {
  errors: { type?: string; message?: string }[];
  headers?: Record<string, unknown>;
}

const permanentTypes = new Set(['FORBIDDEN', 'INSUFFICIENT_SCOPES', 'NOT_FOUND', 'UNPROCESSABLE']);

const reasonForTypes = (types: Set<string | undefined>): Reason => {
  if (types.has('FORBIDDEN') || types.has('INSUFFICIENT_SCOPES')) {
    return 'refused';
  }

  return types.has('NOT_FOUND') ? 'missing' : 'invalid';
};

const fromGraphqlError = (operation: string, { errors, headers }: GraphqlError): Error => {
  const message = `${operation} failed: ${errors.map((error) => error.message).join('; ')}`;
  const isTransientFailure = errors.some(
    ({ type, message: text }) =>
      type === 'RATE_LIMITED' || rateLimitText.test(text ?? '') || !permanentTypes.has(type ?? '')
  );

  return isTransientFailure
    ? new RetryableError(message, { retryAt: retryAtFrom(headers) })
    : new GitHubError(message, reasonForTypes(new Set(errors.map((error) => error.type))));
};

export const toCouncilError = (operation: string, error: unknown): Error => {
  const shape = error as Partial<StatusError & GraphqlError>;

  if (typeof shape?.status === 'number') {
    return fromStatusError(operation, shape as StatusError);
  }

  return Array.isArray(shape?.errors)
    ? fromGraphqlError(operation, shape as GraphqlError)
    : (error as Error);
};
