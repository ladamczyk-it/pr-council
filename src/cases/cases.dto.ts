import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

import { repoPattern } from '#src/common/github-patterns.js';
import { maxInt32 } from '#src/common/max-int32.js';

import { CaseStatus } from '#generated/prisma/enums.js';

export class ListCasesQuery {
  @IsOptional()
  @Matches(repoPattern)
  repo?: string;

  @IsOptional()
  @IsEnum(CaseStatus)
  status?: CaseStatus;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(maxInt32)
  before?: number;
}

export class CaseIdParam {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(maxInt32)
  id: number;
}
