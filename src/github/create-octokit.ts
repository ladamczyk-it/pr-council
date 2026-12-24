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
  const request = { fetch: fetchWithTimeout };

  if (env.GITHUB_TOKEN) {
    if (!/^[!-~]+$/.test(env.GITHUB_TOKEN)) {
      throw new Error('GITHUB_TOKEN must be printable ASCII without whitespace');
    }

    return new Octokit({ auth: env.GITHUB_TOKEN, request });
  }

  const {
    GITHUB_APP_ID: appId,
    GITHUB_APP_PRIVATE_KEY: privateKey = '',
    GITHUB_APP_INSTALLATION_ID: installationId = '',
  } = env;
  const missing = appVariables.filter((name) => !env[name]);

  if (missing.length === appVariables.length) {
    throw new Error(`Set GITHUB_TOKEN, or all of ${appVariables.join(', ')}`);
  }

  if (missing.length > 0) {
    throw new Error(`Missing ${missing.join(', ')}`);
  }

  if (!isPrivateKey(privateKey)) {
    throw new Error('GITHUB_APP_PRIVATE_KEY is not a readable private key');
  }

  if (!/^\d+$/.test(installationId)) {
    throw new Error('GITHUB_APP_INSTALLATION_ID must be digits only');
  }

  return new Octokit({
    authStrategy: createAppAuth,
    request,
    auth: {
      appId,
      privateKey,
      installationId: Number(installationId),
    },
  });
};
