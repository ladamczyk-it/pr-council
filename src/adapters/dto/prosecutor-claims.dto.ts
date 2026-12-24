import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { SEVERITIES } from '#src/config/council-config.dto.js';

// Prisma's Int is 32-bit.
const MAXIMUM_LINE = 2_147_483_647;

class ProsecutorClaim {
  @IsString()
  @IsNotEmpty()
  file: string;

  @ValidateIf((_claim, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAXIMUM_LINE)
  startLine?: number;

  @ValidateIf((_claim, value) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAXIMUM_LINE)
  endLine?: number;

  @IsIn(SEVERITIES)
  severity: (typeof SEVERITIES)[number];

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  objection: string;
}

export class ProsecutorClaimsDto {
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ProsecutorClaim)
  claims: ProsecutorClaim[];
}

export const prosecutorClaimsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['claims'],
  properties: {
    claims: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['file', 'severity', 'title', 'objection'],
        properties: {
          file: { type: 'string', minLength: 1 },
          startLine: { type: 'integer', minimum: 1, maximum: MAXIMUM_LINE },
          endLine: { type: 'integer', minimum: 1, maximum: MAXIMUM_LINE },
          severity: { type: 'string', enum: [...SEVERITIES] },
          title: { type: 'string', minLength: 1, maxLength: 200 },
          objection: { type: 'string', minLength: 1, maxLength: 2000 },
        },
      },
    },
  },
};
