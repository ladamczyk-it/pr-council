import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

// Property names match council.config.yaml.

export const SEVERITIES = ['BLOCKER', 'WARNING', 'NIT'] as const;

class RetryConfig {
  @IsString()
  @IsNotEmpty()
  poll_cron: string;

  // Kept well under the 10-minute stale lock, or the sweeper would restart a turn that is still running.
  @IsInt()
  @Min(1)
  @Max(480)
  cli_timeout_seconds: number;

  @IsInt()
  @Min(1)
  max_retry_attempts: number;

  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  @Min(1, { each: true })
  backoff_minutes: number[];
}

export class RoleConfig {
  @IsIn(['claude', 'agy'])
  engine: 'claude' | 'agy';

  @IsString()
  @IsNotEmpty()
  model: string;

  @IsIn(['low', 'medium', 'high', 'xhigh', 'max'])
  effort: string;

  @IsString()
  @IsNotEmpty()
  skill_path: string;

  // Read-only tools only: no role may write or run commands.
  @IsArray()
  @IsIn(['read', 'grep', 'glob'], { each: true })
  tools: ('read' | 'grep' | 'glob')[];
}

class RolesConfig {
  @IsObject()
  @ValidateNested()
  @Type(() => RoleConfig)
  prosecutor: RoleConfig;

  @IsObject()
  @ValidateNested()
  @Type(() => RoleConfig)
  attorney: RoleConfig;

  @IsObject()
  @ValidateNested()
  @Type(() => RoleConfig)
  judge: RoleConfig;
}

class DiffConfig {
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  ignore_globs: string[];

  @IsInt()
  @Min(1)
  max_diff_bytes: number;

  @IsInt()
  @Min(0)
  context_lines: number;
}

export class CouncilConfig {
  @IsInt()
  @Min(2)
  max_turns: number;

  @IsArray()
  @IsIn(SEVERITIES, { each: true })
  block_on_severities: string[];

  @IsObject()
  @ValidateNested()
  @Type(() => RetryConfig)
  retry: RetryConfig;

  @IsObject()
  @ValidateNested()
  @Type(() => DiffConfig)
  diff: DiffConfig;

  @IsObject()
  @ValidateNested()
  @Type(() => RolesConfig)
  roles: RolesConfig;
}
