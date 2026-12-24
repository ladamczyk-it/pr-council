import { createHmac, timingSafeEqual } from 'node:crypto';

import { Injectable, UnauthorizedException } from '@nestjs/common';

import type { CanActivate, ExecutionContext, RawBodyRequest } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';

@Injectable()
export class GitHubSignatureGuard implements CanActivate {
  private readonly secret: string;

  // Read here: at module top level, .env may not be loaded yet.
  constructor() {
    const secret = process.env.GITHUB_WEBHOOK_SECRET;

    if (!secret?.trim()) {
      throw new Error('Missing GITHUB_WEBHOOK_SECRET: it proves that an event comes from GitHub');
    }

    this.secret = secret;
  }

  canActivate(context: ExecutionContext): boolean {
    const { headers, rawBody } = context
      .switchToHttp()
      .getRequest<RawBodyRequest<IncomingMessage>>();
    const signature = headers['x-hub-signature-256'];

    // Thrown, because returning false would answer 403.
    if (!rawBody || typeof signature !== 'string') {
      throw new UnauthorizedException();
    }

    const expected = Buffer.from(
      `sha256=${createHmac('sha256', this.secret).update(rawBody).digest('hex')}`
    );
    const received = Buffer.from(signature);

    // timingSafeEqual throws on buffers of different lengths.
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      throw new UnauthorizedException();
    }

    return true;
  }
}
