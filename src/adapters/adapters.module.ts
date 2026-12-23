import { Module } from '@nestjs/common';

import { AgyAdapter } from './agy.adapter.js';
import { ClaudeAdapter } from './claude.adapter.js';
import { RunnerService } from './runner.service.js';

@Module({
  providers: [ClaudeAdapter, AgyAdapter, RunnerService],
  exports: [RunnerService],
})
export class AdaptersModule {}
