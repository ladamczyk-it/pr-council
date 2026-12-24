import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { RoleConfig } from '#src/config/council-config.dto.js';

interface RepoMcpConfig {
  mcpServers: { repo: { command: string; args: string[] } };
}

export const repoMcpConfig = (clonePath: string, tools: RoleConfig['tools']): RepoMcpConfig => ({
  mcpServers: {
    repo: {
      command: process.execPath,
      args: [
        // .ts in specs, .js in the build.
        fileURLToPath(new URL(`./repo-mcp${extname(import.meta.url)}`, import.meta.url)),
        clonePath,
        tools.join(),
      ],
    },
  },
});
