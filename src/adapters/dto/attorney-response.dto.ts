import { Type } from 'class-transformer';
import {
  Equals,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

class Citation {
  @IsString()
  @IsNotEmpty()
  file: string;

  @IsInt()
  @Min(1)
  startLine: number;

  @IsInt()
  @Min(1)
  endLine: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  quote: string;
}

class AttorneyResponse {
  @IsString()
  @IsNotEmpty()
  code: string;

  @IsIn(['DEFENDED', 'MITIGATED', 'CONCEDED'])
  status: 'DEFENDED' | 'MITIGATED' | 'CONCEDED';

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  argument: string;

  @IsObject({
    validateIf: ({ status, citation }: AttorneyResponse) =>
      status !== 'CONCEDED' || citation !== undefined,
  })
  @ValidateNested()
  @Type(() => Citation)
  citation?: Citation;

  @IsIn(['WARNING', 'NIT'], {
    validateIf: ({ status }: AttorneyResponse) => status === 'MITIGATED',
  })
  @Equals(undefined, {
    validateIf: ({ status }: AttorneyResponse) => status !== 'MITIGATED',
    message: 'only allowed with MITIGATED',
  })
  proposedSeverity?: 'WARNING' | 'NIT';
}

export class AttorneyResponseDto {
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => AttorneyResponse)
  responses: AttorneyResponse[];
}

export const attorneyResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['responses'],
  properties: {
    responses: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'status', 'argument'],
        properties: {
          code: { type: 'string', minLength: 1 },
          status: { type: 'string', enum: ['DEFENDED', 'MITIGATED', 'CONCEDED'] },
          argument: { type: 'string', minLength: 1, maxLength: 2000 },
          citation: {
            type: 'object',
            description: 'Required for DEFENDED and MITIGATED. Optional for CONCEDED.',
            additionalProperties: false,
            required: ['file', 'startLine', 'endLine', 'quote'],
            properties: {
              file: { type: 'string', minLength: 1 },
              startLine: { type: 'integer', minimum: 1 },
              endLine: { type: 'integer', minimum: 1 },
              quote: { type: 'string', minLength: 1, maxLength: 2000 },
            },
          },
          proposedSeverity: {
            type: 'string',
            description: 'Required for MITIGATED. Omit it for DEFENDED and CONCEDED.',
            enum: ['WARNING', 'NIT'],
          },
        },
      },
    },
  },
};
