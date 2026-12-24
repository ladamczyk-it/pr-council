import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsRFC3339,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

import { parseAndValidate } from '#src/common/validate-dto.js';

// Both author fields are null when the user is, and only then.
const isNotNull = (_dto: object, value: unknown): boolean => value !== null;

// `owner/name`, neither part `.` or `..`: it goes into a GitHub URL.
const repoPattern = /^(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}$)[\w.-]+$/;
const shaPattern = /^[0-9a-f]{40}$/;

export class PullRequestEventDto {
  @IsString()
  action: string;

  @IsBoolean()
  isBaseChanged: boolean;

  @IsBoolean()
  isDraft: boolean;

  @ValidateIf(isNotNull)
  @IsString()
  @IsNotEmpty()
  authorLogin: string | null;

  @ValidateIf(isNotNull)
  @IsString()
  @IsNotEmpty()
  authorType: string | null;

  @Matches(repoPattern)
  repo: string;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  prNumber: number;

  @IsString()
  @IsNotEmpty()
  baseRef: string;

  @IsString()
  @IsNotEmpty()
  headRef: string;

  @Matches(shaPattern)
  baseSha: string;

  @Matches(shaPattern)
  headSha: string;

  @IsString()
  prTitle: string;

  @IsString()
  prBody: string;

  // A string while it is checked: `new Date(null)` is a valid date in 1970.
  @IsRFC3339()
  prUpdatedAt: Date;
}

// Only lets the fields be picked; parseAndValidate is what checks them.
type Unchecked = { [field: string]: Unchecked } | null | undefined;

export const readPullRequestEvent = async (body: unknown): Promise<PullRequestEventDto> => {
  const event = body as Unchecked;
  const pullRequest = event?.pull_request;
  const user = pullRequest?.user;

  const dto = await parseAndValidate(PullRequestEventDto, {
    action: event?.action,
    isBaseChanged: event?.changes?.base !== undefined,
    isDraft: pullRequest?.draft,
    // `?? undefined`: only a null user gives null, never a user with a null field.
    authorLogin: user === null ? null : (user?.login ?? undefined),
    authorType: user === null ? null : (user?.type ?? undefined),
    repo: event?.repository?.full_name,
    prNumber: pullRequest?.number,
    baseRef: pullRequest?.base?.ref,
    headRef: pullRequest?.head?.ref,
    baseSha: pullRequest?.base?.sha,
    headSha: pullRequest?.head?.sha,
    prTitle: pullRequest?.title,
    prBody: pullRequest?.body === null ? '' : pullRequest?.body,
    prUpdatedAt: pullRequest?.updated_at,
  });
  dto.prUpdatedAt = new Date(dto.prUpdatedAt);

  return dto;
};
