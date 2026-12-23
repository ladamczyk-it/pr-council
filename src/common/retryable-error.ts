/** Tells the queue to try again; any other error fails the case for good. */
export class RetryableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message.slice(0, 1000), options);
  }
}
