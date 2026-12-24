import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';

import { DocketService } from '#src/council/docket.service.js';

import { toCaseDetails, toCaseListItem } from './case-response.js';
import { CaseIdParam, ListCasesQuery } from './cases.dto.js';

import type { CaseDetails, CaseListItem } from './case-response.js';

@Controller('cases')
export class CasesController {
  constructor(private readonly docket: DocketService) {}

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
}
