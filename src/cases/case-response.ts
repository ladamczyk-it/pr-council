import type { Case, CaseEvent, Claim } from '#generated/prisma/client.js';
import type { LoadedCase } from '#src/council/docket.service.js';

// GitHub ids are BigInt in the database, which JSON cannot carry.
type WithNumberIds<Row> = {
  [Field in keyof Row]: bigint extends Row[Field]
    ? Exclude<Row[Field], bigint> | number
    : Row[Field];
};

export type CaseListItem = WithNumberIds<Omit<Case, 'prBody'>>;

export type CaseDetails = WithNumberIds<Case> & {
  claims: WithNumberIds<Claim>[];
  events: CaseEvent[];
};

const toNumberId = (id: bigint | null): number | null => (id === null ? null : Number(id));

export const toCaseListItem = (found: Omit<Case, 'prBody'>): CaseListItem => ({
  ...found,
  githubReviewId: toNumberId(found.githubReviewId),
});

export const toCaseDetails = (found: LoadedCase): CaseDetails => ({
  ...toCaseListItem(found),
  prBody: found.prBody,
  claims: found.claims.map((claim) => ({
    ...claim,
    githubRootCommentId: toNumberId(claim.githubRootCommentId),
  })),
  events: found.events,
});
