import { Injectable } from '@nestjs/common';

import type { CanActivate, ExecutionContext } from '@nestjs/common';

const localHostnames = new Set(['localhost', '127.0.0.1', '[::1]']);

// The case routes have no login: without this, a DNS rebinding page reads them as same-origin.
@Injectable()
export class LocalHostGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    // Express takes X-Forwarded-Host only under `trust proxy`, which the app leaves off.
    const { hostname } = context.switchToHttp().getRequest<{ hostname?: string }>();

    return hostname !== undefined && localHostnames.has(hostname);
  }
}
