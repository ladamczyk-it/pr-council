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

class ProsecutorEvaluation {
  @IsString()
  @IsNotEmpty()
  code: string;

  @IsIn(['DISMISSED', 'UPHELD'])
  status: 'DISMISSED' | 'UPHELD';

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}

export class ProsecutorEvaluationDto {
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ProsecutorEvaluation)
  evaluations: ProsecutorEvaluation[];
}

export const prosecutorEvaluationSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['evaluations'],
  properties: {
    evaluations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'status', 'reason'],
        properties: {
          code: { type: 'string', minLength: 1 },
          status: { type: 'string', enum: ['DISMISSED', 'UPHELD'] },
          reason: { type: 'string', minLength: 1, maxLength: 1000 },
        },
      },
    },
  },
};
