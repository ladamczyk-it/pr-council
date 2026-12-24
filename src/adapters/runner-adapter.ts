import type { RoleConfig } from '#src/config/council-config.dto.js';

export interface RunRequest {
  role: RoleConfig;
  prompt: string;
  schema: object;
  clonePath: string;
}

export interface RunnerAdapter {
  run(request: RunRequest): Promise<unknown>;
}
