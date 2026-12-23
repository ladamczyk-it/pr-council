import { Injectable } from '@nestjs/common';

import { RetryableError } from '#src/common/retryable-error.js';
import { CouncilConfig, type RoleConfig } from '#src/config/council-config.dto.js';

import { repoMcpConfig } from './repo-mcp-config.js';
import { runCli } from './run-cli.js';
import type { RunnerAdapter, RunRequest } from './runner-adapter.js';

const toolArguments = (tools: RoleConfig['tools'], clonePath: string): string[] =>
  tools.length === 0
    ? []
    : [
        '--mcp-config',
        JSON.stringify(repoMcpConfig(clonePath, tools)),
        '--allowedTools',
        tools.map((tool) => `mcp__repo__${tool}`).join(),
      ];

@Injectable()
export class ClaudeAdapter implements RunnerAdapter {
  constructor(private readonly config: CouncilConfig) {}

  async run({ role, prompt, schema, clonePath }: RunRequest): Promise<unknown> {
    const { exitCode, output, stderr } = await runCli({
      binary: 'claude',
      args: [
        '-p',
        '--restricted',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--output-format',
        'json',
        '--json-schema',
        JSON.stringify(schema),
        '--model',
        role.model,
        '--effort',
        role.effort,
        '--tools',
        '',
        ...toolArguments(role.tools, clonePath),
      ],
      input: prompt,
      timeoutInSeconds: this.config.retry.cli_timeout_seconds,
    });

    if (exitCode !== 0 || output.is_error !== false || !output.structured_output) {
      // The error keeps only its first 1000 characters, and the end of stderr says why.
      const reason = typeof output.result === 'string' ? output.result : stderr.slice(-800);
      throw new RetryableError(`claude failed: ${reason}`);
    }

    return output.structured_output;
  }
}
