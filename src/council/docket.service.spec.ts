import { parseAndValidate } from '#src/common/validate-dto.js';
import { AttorneyResponseDto } from '#src/adapters/dto/attorney-response.dto.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

import { DocketService, type CompletedTurn } from './docket.service.js';

import type { Prisma } from '#generated/prisma/client.js';

const prisma = new PrismaService();
const docket = new DocketService(prisma);
const createdIds: number[] = [];

const longAgo = new Date('2020-01-01T00:00:00Z');

const createCase = async (data: Partial<Prisma.CaseCreateInput> = {}) => {
  const created = await prisma.case.create({
    data: {
      repo: 'acme/shop',
      prNumber: 7,
      baseSha: 'b'.repeat(40),
      headSha: 'a'.repeat(40),
      headRef: 'feature',
      prTitle: 'Title',
      lockedAt: longAgo,
      ...data,
    },
  });
  createdIds.push(created.id);

  return created.id;
};

const claim = {
  code: 'C1',
  filePath: 'src/a.ts',
  startLine: 3,
  endLine: 5,
  subjectType: 'line',
  severity: 'BLOCKER',
  title: 'Limit is never reset',
  objection: 'The counter only grows.',
};

afterAll(async () => {
  await prisma.case.deleteMany({ where: { id: { in: createdIds } } });
  await prisma.$disconnect();
});

describe('DocketService.saveTurn', () => {
  it("saves an attorney's answer without a citation and reads it back equal", async () => {
    const id = await createCase({ currentTurn: 1, claims: { create: [claim] } });
    const payload = await parseAndValidate(AttorneyResponseDto, {
      responses: [{ code: 'C1', status: 'CONCEDED', argument: 'True.' }],
    });

    await docket.saveTurn(id, { turn: 2, role: 'ATTORNEY', nextRole: 'JUDGE', payload });

    const loaded = await docket.load(id);
    expect(loaded?.events.map((event) => event.payload)).toStrictEqual([
      { responses: [{ code: 'C1', status: 'CONCEDED', argument: 'True.' }] },
    ]);
  });
});

const scope = {
  coverage: { full: 1, partial: 0, too_large: 0, binary: 0, ignored: 0 },
  ignoredFiles: [],
  droppedSeverities: [],
};

const fileClaim = {
  ...claim,
  code: 'C2',
  startLine: null,
  endLine: null,
  subjectType: 'file',
  severity: 'NIT',
};

const firstTurn: CompletedTurn = {
  turn: 1,
  role: 'PROSECUTOR',
  nextRole: 'ATTORNEY',
  payload: { claims: [], scope },
  newClaims: [claim, fileClaim],
};

describe('DocketService.saveTurn on turn 1', () => {
  it('creates the claims and the event and moves the case on', async () => {
    const id = await createCase();
    const before = Date.now();

    await expect(docket.saveTurn(id, firstTurn)).resolves.toBe(true);

    const loaded = await docket.load(id);
    expect(loaded).toMatchObject({
      currentTurn: 1,
      nextRole: 'ATTORNEY',
      status: 'IN_PROGRESS',
      verdictSource: null,
      claims: [
        { ...claim, status: 'OPEN' },
        { ...fileClaim, status: 'OPEN' },
      ],
      events: [{ turn: 1, role: 'PROSECUTOR', payload: { claims: [], scope } }],
    });
    expect(loaded?.lockedAt?.getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('DocketService.saveTurn repeated', () => {
  it('returns false the second time and changes no row', async () => {
    const id = await createCase();
    await docket.saveTurn(id, firstTurn);
    const saved = await docket.load(id);

    await expect(docket.saveTurn(id, { ...firstTurn, nextRole: 'JUDGE' })).resolves.toBe(false);

    expect(await docket.load(id)).toStrictEqual(saved);
  });
});

describe('DocketService on a superseded case', () => {
  it('returns false from every guarded method and leaves the case unchanged', async () => {
    const id = await createCase({ status: 'SUPERSEDED' });
    const before = await docket.load(id);

    await expect(docket.renewLock(id, 'ATTORNEY')).resolves.toBe(false);
    await expect(docket.saveTurn(id, firstTurn)).resolves.toBe(false);
    await expect(docket.closeCase(id, 'APPROVE', 9n)).resolves.toBe(false);

    expect(await docket.load(id)).toStrictEqual(before);
  });
});

describe('DocketService.saveTurn that fails at the event', () => {
  it('leaves the case and the claims as they were', async () => {
    const taken = { turn: 2, role: 'ATTORNEY', payload: {} } as const;
    const id = await createCase({
      currentTurn: 1,
      claims: { create: [claim] },
      events: { create: [taken] },
    });
    const before = await docket.load(id);
    const payload = {
      responses: [{ code: 'C1', status: 'CONCEDED', argument: 'True.' } as const],
    };
    const turn = { turn: 2, role: 'ATTORNEY', nextRole: 'JUDGE', payload } as const;

    // Another event already holds turn 2, so the last write is refused.
    await expect(docket.saveTurn(id, turn)).rejects.toThrow('Unique constraint');

    expect(await docket.load(id)).toStrictEqual(before);
  });
});

const citation = { file: 'src/a.ts', startLine: 3, endLine: 4, quote: 'count += 1' };

const argued = {
  ...claim,
  status: 'MITIGATED',
  defenseText: 'Old.',
  defenseCitation: '{"file":"old.ts"}',
  proposedSeverity: 'NIT',
} as const;

describe("DocketService.saveTurn on an attorney's turn", () => {
  it('writes each answer and clears what the new one leaves out', async () => {
    const otherId = await createCase({ claims: { create: [argued] } });
    const id = await createCase({
      currentTurn: 2,
      claims: { create: [argued, { ...argued, code: 'C2' }, { ...argued, code: 'C3' }] },
    });
    const payload = await parseAndValidate(AttorneyResponseDto, {
      responses: [
        { code: 'C1', status: 'DEFENDED', argument: 'It is reset.', citation },
        { code: 'C2', status: 'CONCEDED', argument: 'True.' },
        {
          code: 'C3',
          status: 'MITIGATED',
          argument: 'Small.',
          citation,
          proposedSeverity: 'WARNING',
        },
      ],
    });

    await docket.saveTurn(id, { turn: 3, role: 'ATTORNEY', nextRole: 'PROSECUTOR', payload });

    const loaded = await docket.load(id);
    expect(loaded?.claims).toMatchObject([
      {
        status: 'DEFENDED',
        defenseText: 'It is reset.',
        defenseCitation: '{"file":"src/a.ts","startLine":3,"endLine":4,"quote":"count += 1"}',
        proposedSeverity: null,
      },
      { status: 'CONCEDED', defenseText: 'True.', defenseCitation: null, proposedSeverity: null },
      { status: 'MITIGATED', defenseText: 'Small.', proposedSeverity: 'WARNING' },
    ]);
    expect((await docket.load(otherId))?.claims).toMatchObject([argued]);
  });
});

describe('DocketService.renewLock', () => {
  it.each([
    ['QUEUED', 'PROSECUTOR', 'IN_PROGRESS', 'ATTORNEY'],
    ['RETRY_WAIT', 'ATTORNEY', 'IN_PROGRESS', 'PROSECUTOR'],
    ['RETRY_WAIT', 'JUDGE', 'AWAITING_JUDGE', 'PROSECUTOR'],
    ['AWAITING_JUDGE', 'ATTORNEY', 'IN_PROGRESS', 'JUDGE'],
    ['IN_PROGRESS', 'JUDGE', 'AWAITING_JUDGE', 'ATTORNEY'],
  ] as const)('takes a %s case before the %s to %s', async (from, role, status, lastRole) => {
    const id = await createCase({ status: from, nextRole: lastRole });
    const before = Date.now();

    await expect(docket.renewLock(id, role)).resolves.toBe(true);

    const loaded = await docket.load(id);
    expect(loaded).toMatchObject({ status, nextRole: role });
    expect(loaded?.lockedAt?.getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('DocketService.closeCase', () => {
  it.each([
    ['APPROVE', 'RESOLVED_APPROVED'],
    ['REQUEST_CHANGES', 'RESOLVED_CHANGES_REQUESTED'],
    ['COMMENT', 'RESOLVED_COMMENTED'],
  ] as const)('closes a case on %s as %s', async (event, status) => {
    const id = await createCase({ status: 'AWAITING_JUDGE' });
    const before = Date.now();

    await expect(docket.closeCase(id, event, 9_007_199_254_740_993n)).resolves.toBe(true);

    const loaded = await docket.load(id);
    expect(loaded).toMatchObject({ status, githubReviewId: 9_007_199_254_740_993n });
    expect(loaded?.resolvedAt?.getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe("DocketService.saveTurn on the prosecutor's and the judge's turns", () => {
  const defended = { ...argued, status: 'DEFENDED' } as const;
  const kept = {
    defenseText: 'Old.',
    defenseCitation: '{"file":"old.ts"}',
    proposedSeverity: 'NIT',
  };

  it('writes only the status of an evaluation', async () => {
    const id = await createCase({ currentTurn: 2, claims: { create: [defended] } });
    const payload = {
      evaluations: [{ code: 'C1', status: 'DISMISSED', reason: 'Right.' } as const],
    };

    await docket.saveTurn(id, { turn: 3, role: 'PROSECUTOR', nextRole: 'JUDGE', payload });

    expect(await docket.load(id)).toMatchObject({
      status: 'AWAITING_JUDGE',
      verdictSource: null,
      claims: [{ ...kept, status: 'DISMISSED', judgeRationale: null }],
    });
  });

  it('writes a ruling and marks the verdict as the judge ruled it', async () => {
    const id = await createCase({ currentTurn: 3, claims: { create: [defended] } });
    const payload = {
      verdicts: [{ code: 'C1', status: 'SUSTAINED', rationale: 'No reset.' } as const],
      summary: 'One problem.',
      event: 'REQUEST_CHANGES',
    } as const;
    const turn = { turn: 4, role: 'JUDGE', nextRole: 'JUDGE' } as const;

    await docket.saveTurn(id, {
      ...turn,
      payload: { ...payload, verdicts: [...payload.verdicts] },
    });

    expect(await docket.load(id)).toMatchObject({
      verdictSource: 'JUDGE_RULING',
      claims: [{ ...kept, status: 'SUSTAINED', judgeRationale: 'No reset.' }],
    });
  });

  it('marks a verdict without rulings as consensus', async () => {
    const id = await createCase();
    const payload = { verdicts: [], summary: 'Fine.', event: 'APPROVE' } as const;
    const turn = { turn: 1, role: 'JUDGE', nextRole: 'JUDGE' } as const;

    await docket.saveTurn(id, { ...turn, payload: { ...payload, verdicts: [] } });

    expect(await docket.load(id)).toMatchObject({ verdictSource: 'CONSENSUS' });
  });
});

describe('DocketService threads', () => {
  const second = { ...claim, code: 'C2' };

  it('saves the thread on its claim alone, then marks it resolved', async () => {
    const id = await createCase({ claims: { create: [claim, second] } });
    const first = await prisma.claim.findFirstOrThrow({ where: { caseId: id, code: 'C1' } });

    await docket.saveThread(first.id, {
      rootCommentId: 9_007_199_254_740_993n,
      threadId: 'thread-1',
    });

    expect((await docket.load(id))?.claims).toMatchObject([
      {
        githubRootCommentId: 9_007_199_254_740_993n,
        githubThreadId: 'thread-1',
        isThreadResolved: false,
      },
      { githubRootCommentId: null, githubThreadId: null },
    ]);

    await docket.markThreadResolved(first.id);

    expect((await docket.load(id))?.claims).toMatchObject([
      { isThreadResolved: true },
      { isThreadResolved: false },
    ]);
  });
});

describe('DocketService.load', () => {
  it('lists claims by id and events by turn', async () => {
    const events = [2, 1].map((turn) => ({ turn, role: 'ATTORNEY', payload: {} }) as const);
    const id = await createCase({ events: { create: events } });

    for (const code of ['C2', 'C1']) {
      await prisma.claim.create({ data: { ...claim, code, caseId: id } });
    }

    const loaded = await docket.load(id);

    expect(loaded?.claims.map(({ code }) => code)).toStrictEqual(['C2', 'C1']);
    expect(loaded?.events.map(({ turn }) => turn)).toStrictEqual([1, 2]);
  });

  it('gives null for an unknown case', async () => {
    await expect(docket.load(-1)).resolves.toBeNull();
  });
});

describe('DocketService guards', () => {
  it.each([
    'RESOLVED_APPROVED',
    'RESOLVED_CHANGES_REQUESTED',
    'RESOLVED_COMMENTED',
    'FAILED_PERMANENT',
  ] as const)('refuses every change to a %s case', async (status) => {
    const id = await createCase({ status });
    const before = await docket.load(id);

    await expect(docket.renewLock(id, 'ATTORNEY')).resolves.toBe(false);
    await expect(docket.saveTurn(id, firstTurn)).resolves.toBe(false);
    await expect(docket.closeCase(id, 'APPROVE', 9n)).resolves.toBe(false);

    expect(await docket.load(id)).toStrictEqual(before);
  });

  it('refuses a turn that skips one', async () => {
    const id = await createCase();

    await expect(docket.saveTurn(id, { ...firstTurn, turn: 2 })).resolves.toBe(false);
  });
});
