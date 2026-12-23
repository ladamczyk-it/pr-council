import { readFile } from 'node:fs/promises';

import { Injectable } from '@nestjs/common';
import type { ClassConstructor } from 'class-transformer';

import { RetryableError } from '#src/common/retryable-error.js';
import { parseAndValidate } from '#src/common/validate-dto.js';

import { CouncilConfig, type RoleConfig } from '#src/config/council-config.dto.js';

import { AgyAdapter } from './agy.adapter.js';
import { ClaudeAdapter } from './claude.adapter.js';
import { AttorneyResponseDto, attorneyResponseSchema } from './dto/attorney-response.dto.js';
import { JudgeVerdictDto, judgeVerdictSchema } from './dto/judge-verdict.dto.js';
import { ProsecutorClaimsDto, prosecutorClaimsSchema } from './dto/prosecutor-claims.dto.js';
import {
  ProsecutorEvaluationDto,
  prosecutorEvaluationSchema,
} from './dto/prosecutor-evaluation.dto.js';
import type { RunnerAdapter } from './runner-adapter.js';

interface TaskResults {
  claims: ProsecutorClaimsDto;
  evaluation: ProsecutorEvaluationDto;
  defense: AttorneyResponseDto;
  verdict: JudgeVerdictDto;
}

const tasks: {
  [Task in keyof TaskResults]: {
    role: keyof CouncilConfig['roles'];
    schema: object;
    dto: ClassConstructor<TaskResults[Task]>;
  };
} = {
  claims: { role: 'prosecutor', schema: prosecutorClaimsSchema, dto: ProsecutorClaimsDto },
  evaluation: {
    role: 'prosecutor',
    schema: prosecutorEvaluationSchema,
    dto: ProsecutorEvaluationDto,
  },
  defense: { role: 'attorney', schema: attorneyResponseSchema, dto: AttorneyResponseDto },
  verdict: { role: 'judge', schema: judgeVerdictSchema, dto: JudgeVerdictDto },
};

@Injectable()
export class RunnerService {
  private readonly adapters: Record<RoleConfig['engine'], RunnerAdapter>;

  constructor(
    private readonly config: CouncilConfig,
    claudeAdapter: ClaudeAdapter,
    agyAdapter: AgyAdapter
  ) {
    this.adapters = { claude: claudeAdapter, agy: agyAdapter };
  }

  async run<Task extends keyof TaskResults>(
    task: Task,
    prompt: string,
    clonePath: string
  ): Promise<TaskResults[Task]> {
    const { role: roleName, schema, dto } = tasks[task];
    const role = this.config.roles[roleName];
    const skill = await readFile(role.skill_path, 'utf8');
    const answer = await this.adapters[role.engine].run({
      role,
      prompt: `${skill.trimEnd()}\n\n${prompt}`,
      schema,
      clonePath,
    });

    try {
      return await parseAndValidate<TaskResults[Task]>(dto, answer);
    } catch (error) {
      // parseAndValidate only throws a plain Error.
      throw new RetryableError((error as Error).message, { cause: error });
    }
  }
}
