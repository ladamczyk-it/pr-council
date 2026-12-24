import { Type } from 'class-transformer';
import { IsArray, IsIn, IsNotEmpty, IsObject, IsString, ValidateNested } from 'class-validator';

class JudgeVerdict {
  @IsString()
  @IsNotEmpty()
  code: string;

  @IsIn(['SUSTAINED', 'OVERRULED'])
  status: 'SUSTAINED' | 'OVERRULED';

  @IsString()
  @IsNotEmpty()
  rationale: string;
}

export class JudgeVerdictDto {
  @IsArray()
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => JudgeVerdict)
  verdicts: JudgeVerdict[];
}

export const judgeVerdictSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'status', 'rationale'],
        properties: {
          code: { type: 'string', minLength: 1 },
          status: { type: 'string', enum: ['SUSTAINED', 'OVERRULED'] },
          rationale: { type: 'string', minLength: 1 },
        },
      },
    },
  },
};
