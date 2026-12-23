import { Module } from '@nestjs/common';
import { Octokit } from '@octokit/rest';

import { createOctokit } from './create-octokit.js';

@Module({
  // The environment is read in the factory, because .env is loaded by ConfigModule.forRoot().
  providers: [{ provide: Octokit, useFactory: () => createOctokit(process.env) }],
})
export class GitHubModule {}
