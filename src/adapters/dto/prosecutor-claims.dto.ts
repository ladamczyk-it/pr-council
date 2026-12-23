import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { SEVERITIES } from '#src/config/council-config.dto.js';

class ProsecutorClaim {
  @IsString()
  @IsNotEmpty()
  file: string;

  @ValidateIf((_claim, value) => value !== undefined)
  @IsInt()
  @Min(1)
  startLine?: number;

  @ValidateIf((_claim, value) => value !== undefined)
  @IsInt()
  @Min(1)
  endLine?: number;

  @IsIn(SEVERITIES)
  severity: (typeof SEVERITIES)[number];

  @IsString()
  @IsNotEmpty()
  title: string;

  @IsString()
  @IsNotEmpty()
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
          startLine: { type: 'integer', minimum: 1 },
          endLine: { type: 'integer', minimum: 1 },
          severity: { type: 'string', enum: [...SEVERITIES] },
          title: { type: 'string', minLength: 1 },
          objection: { type: 'string', minLength: 1 },
        },
      },
    },
  },
};
