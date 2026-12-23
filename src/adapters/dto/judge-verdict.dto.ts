import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

class JudgeVerdict {
  @IsString()
  @IsNotEmpty()
  code: string;

  @IsIn(['SUSTAINED', 'OVERRULED'])
  status: 'SUSTAINED' | 'OVERRULED';

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  rationale: string;
}

export class JudgeVerdictDto {
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => JudgeVerdict)
  verdicts: JudgeVerdict[];

  @IsString()
  @IsNotEmpty()
  summary: string;
}

export const judgeVerdictSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts', 'summary'],
  properties: {
    summary: { type: 'string', minLength: 1 },
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'status', 'rationale'],
        properties: {
          code: { type: 'string', minLength: 1 },
          status: { type: 'string', enum: ['SUSTAINED', 'OVERRULED'] },
          rationale: { type: 'string', minLength: 1, maxLength: 1000 },
        },
      },
    },
  },
};
