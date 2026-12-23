import { Injectable } from '@nestjs/common';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import { CouncilConfig } from '#src/config/council-config.dto.js';

import { repoMcpConfig } from './repo-mcp-config.js';
import { runCli } from './run-cli.js';
import type { RunnerAdapter, RunRequest } from './runner-adapter.js';

const deniedPermissions = [
  'command(*)',
  'write_file(*)',
  'read_url(*)',
  'execute_url(*)',
  'read_file(*)',
];

// Linux caps one argument at 131,072 bytes, its final NUL included.
const argumentByteLimit = 131_071;

@Injectable()
export class AgyAdapter implements RunnerAdapter {
  constructor(private readonly config: CouncilConfig) {}

  async run({ role, prompt, schema, clonePath }: RunRequest): Promise<unknown> {
    // Node refuses an argument holding a NUL.
    const promptArgument = `-p=${prompt.replaceAll('\0', '')}`;

    if (Buffer.byteLength(promptArgument) > argumentByteLimit) {
      throw new UnreviewableError(
        'This pull request is too large to review. Split it into smaller pull requests.'
      );
    }

    const hasTools = role.tools.length > 0;
    const permissions = {
      allow: role.tools.map((tool) => `mcp(repo/${tool})`),
      // Denying mcp(*) to a role with tools would block our server too.
      deny: hasTools ? deniedPermissions : [...deniedPermissions, 'mcp(*)'],
    };

    const { exitCode, output, stderr } = await runCli({
      binary: 'agy',
      args: [
        '--no-server',
        '--sandbox',
        '--output-format',
        'json',
        '--json-schema',
        JSON.stringify(schema),
        '--model',
        role.model,
        '--effort',
        role.effort,
        '--settings',
        JSON.stringify({ permissions }),
        promptArgument,
      ],
      input: '',
      mcpConfig: hasTools ? repoMcpConfig(clonePath, role.tools) : undefined,
      timeoutInSeconds: this.config.retry.cli_timeout_seconds,
    });

    if (exitCode !== 0 || output.status !== 'SUCCESS' || !output.structured_output) {
      // The error keeps only its first 1000 characters, and the end of stderr says why.
      const reason = typeof output.error === 'string' ? output.error : stderr.slice(-800);
      throw new RetryableError(`agy failed: ${reason}`);
    }

    return output.structured_output;
  }
}
