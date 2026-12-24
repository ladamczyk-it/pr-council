import { createPrivateKey } from 'node:crypto';

import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/rest';

const appVariables = ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_INSTALLATION_ID'];

const isPrivateKey = (value: string): boolean => {
  try {
    // Octokit unescapes the newlines the same way before it signs.
    createPrivateKey(value.replaceAll('\\n', '\n'));

    return true;
  } catch {
    return false;
  }
};

// Octokit has no time limit of its own.
const fetchWithTimeout = (url: string, init: RequestInit): Promise<Response> =>
  globalThis.fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });

export const createOctokit = (env: NodeJS.ProcessEnv): Octokit => {
  const {
    GITHUB_APP_ID: appId,
    GITHUB_APP_PRIVATE_KEY: privateKey = '',
    GITHUB_APP_INSTALLATION_ID: installationId = '',
  } = env;
  const missing = appVariables.filter((name) => !env[name]);

  if (missing.length > 0) {
    throw new Error(`Missing ${missing.join(', ')}: the council logs in as a GitHub App`);
  }

  if (!isPrivateKey(privateKey)) {
    throw new Error('GITHUB_APP_PRIVATE_KEY is not a readable private key');
  }

  if (!/^\d+$/.test(installationId)) {
    throw new Error('GITHUB_APP_INSTALLATION_ID must be digits only');
  }

  return new Octokit({
    authStrategy: createAppAuth,
    request: { fetch: fetchWithTimeout },
    auth: {
      appId,
      privateKey,
      installationId: Number(installationId),
    },
  });
};
