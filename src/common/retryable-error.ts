/** Tells the queue to try again; any other error fails the case for good. */
export class RetryableError extends Error {
  readonly retryAt?: Date;

  constructor(message: string, options?: ErrorOptions & { retryAt?: Date }) {
    super(message.slice(0, 1000), options);
    const retryAt = options?.retryAt;
    this.retryAt = Number.isNaN(retryAt?.getTime()) ? undefined : retryAt;
  }
}
