import { RetryableError } from '#src/common/retryable-error.js';

describe('RetryableError', () => {
  it('keeps a given retryAt', () => {
    const retryAt = new Date(1766480000000);

    expect(new RetryableError('later', { retryAt }).retryAt).toStrictEqual(retryAt);
  });

  it('has no retryAt by default', () => {
    expect(new RetryableError('later').retryAt).toBeUndefined();
  });

  it('still cuts its message to 1000 characters when given a retryAt', () => {
    const error = new RetryableError('x'.repeat(5000), { retryAt: new Date(1766480000000) });

    expect(error.message).toBe('x'.repeat(1000));
  });
});

describe('RetryableError with an unusable retryAt', () => {
  it('drops an Invalid Date', () => {
    expect(new RetryableError('later', { retryAt: new Date(Number.NaN) }).retryAt).toBeUndefined();
  });
});
