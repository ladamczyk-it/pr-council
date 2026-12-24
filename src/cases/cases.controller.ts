import { Controller, Get, NotFoundException, Param } from '@nestjs/common';

import { DocketService } from '#src/council/docket.service.js';

import { toCaseDetails } from './case-response.js';
import { CaseIdParam } from './cases.dto.js';

import type { CaseDetails } from './case-response.js';

@Controller('cases')
export class CasesController {
  constructor(private readonly docket: DocketService) {}

  @Get(':id')
  async findOne(@Param() { id }: CaseIdParam): Promise<CaseDetails> {
    const found = await this.docket.load(id);

    if (!found) {
      throw new NotFoundException(`case ${id} is unknown`);
    }

    return toCaseDetails(found);
  }
}
