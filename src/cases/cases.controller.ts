import {
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { DocketService } from '#src/council/docket.service.js';
import { CouncilQueue } from '#src/queue/council-queue.js';

import { toCaseDetails, toCaseListItem } from './case-response.js';
import { CaseIdParam, ListCasesQuery } from './cases.dto.js';
import { LocalHostGuard } from './local-host.guard.js';

import type { CaseDetails, CaseListItem } from './case-response.js';

@Controller('cases')
@UseGuards(LocalHostGuard)
export class CasesController {
  constructor(
    private readonly docket: DocketService,
    private readonly queue: CouncilQueue
  ) {}

  @Get()
  async findAll(@Query() query: ListCasesQuery): Promise<CaseListItem[]> {
    const found = await this.docket.listCases(query);

    return found.map(toCaseListItem);
  }

  @Get(':id')
  async findOne(@Param() { id }: CaseIdParam): Promise<CaseDetails> {
    const found = await this.docket.load(id);

    if (!found) {
      throw new NotFoundException(`case ${id} is unknown`);
    }

    return toCaseDetails(found);
  }

  @Post(':id/retry')
  @HttpCode(202)
  async retry(@Param() { id }: CaseIdParam): Promise<{ caseId: number }> {
    const answer = await this.docket.retryCase(id);

    if (!answer) {
      throw new NotFoundException(`case ${id} is unknown`);
    }

    if ('refused' in answer) {
      throw new ConflictException(answer.refused);
    }

    this.queue.enqueue(answer.caseId);

    return answer;
  }
}
