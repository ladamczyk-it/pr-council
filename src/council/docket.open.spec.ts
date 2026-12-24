import { fakeCouncil, type FakeCouncil } from '../../test/helpers/fakeCouncil.js';

const repo = 'acme/intake-open';
const otherRepo = 'acme/intake-open-other';

let council: FakeCouncil;
let lastPrNumber = 0;

beforeAll(async () => {
  council = await fakeCouncil();
});

afterAll(async () => {
  await council.prisma.case.deleteMany({ where: { repo: { in: [repo, otherRepo] } } });
  await council.close();
});

const at = (seconds: number) => new Date(Date.UTC(2030, 0, 1, 0, 0, seconds));

// Every test takes its own pull request, so none sees another's cases.
const newPullRequest = () => {
  lastPrNumber += 1;

  return {
    repo,
    prNumber: lastPrNumber,
    baseRef: 'main',
    headRef: 'feature',
    baseSha: 'b'.repeat(40),
    headSha: 'a'.repeat(40),
    prTitle: 'Title',
    prBody: 'Body',
    prUpdatedAt: at(10),
  };
};

describe('DocketService.openCase on a first event', () => {
  it('creates a QUEUED case holding every field it was given', async () => {
    const event = newPullRequest();

    const opened = await council.docket.openCase(event);

    expect(opened).toStrictEqual({ caseId: expect.any(Number) });
    const { caseId } = opened as { caseId: number };
    await expect(council.docket.load(caseId)).resolves.toMatchObject({
      ...event,
      status: 'QUEUED',
    });
  });
});

const running = ['QUEUED', 'IN_PROGRESS', 'RETRY_WAIT', 'AWAITING_JUDGE'] as const;
const resolved = ['RESOLVED_APPROVED', 'RESOLVED_CHANGES_REQUESTED', 'RESOLVED_COMMENTED'] as const;

type Event = ReturnType<typeof newPullRequest>;

const caseOf = (event: Event, data: object = {}) => council.createCase({ ...event, ...data });

const casesOf = (event: Event) =>
  council.prisma.case.findMany({
    where: { repo: event.repo, prNumber: event.prNumber },
    orderBy: { id: 'asc' },
  });

const statusesOf = async (event: Event) => (await casesOf(event)).map(({ status }) => status);

describe('DocketService.openCase when the pull request has moved on', () => {
  it.each(
    running.flatMap((status) => [
      [status, 'headSha', { headSha: 'c'.repeat(40) }] as const,
      [status, 'baseRef', { baseRef: 'release' }] as const,
    ])
  )('supersedes a %s case on another %s and creates one', async (status, _field, change) => {
    const event = newPullRequest();
    await caseOf(event, { status });

    await expect(council.docket.openCase({ ...event, ...change })).resolves.toStrictEqual({
      caseId: expect.any(Number),
    });

    await expect(statusesOf(event)).resolves.toStrictEqual(['SUPERSEDED', 'QUEUED']);
  });
});

describe('DocketService.openCase next to other cases', () => {
  it('creates nothing when only the baseSha is another one', async () => {
    const event = newPullRequest();
    await caseOf(event);

    await expect(
      council.docket.openCase({ ...event, baseSha: 'd'.repeat(40) })
    ).resolves.toStrictEqual({ ignored: 'this commit already has a case' });

    await expect(statusesOf(event)).resolves.toStrictEqual(['QUEUED']);
  });

  it.each([
    ['pull request', { prNumber: 100_000 }],
    ['repository', { repo: otherRepo }],
  ])('leaves a case of another %s as it is', async (_what, change) => {
    const event = newPullRequest();
    const other = await caseOf({ ...event, ...change });
    const before = await council.docket.load(other);

    await council.docket.openCase({ ...event, headSha: 'c'.repeat(40) });

    await expect(council.docket.load(other)).resolves.toStrictEqual(before);
  });
});

describe('DocketService.openCase on a commit that has a case', () => {
  it.each([...running, ...resolved])('creates nothing next to a %s case', async (status) => {
    const event = newPullRequest();
    await caseOf(event, { status });

    await expect(council.docket.openCase(event)).resolves.toStrictEqual({
      ignored: 'this commit already has a case',
    });

    await expect(statusesOf(event)).resolves.toStrictEqual([status]);
  });

  it.each(['FAILED_PERMANENT', 'SUPERSEDED'] as const)(
    'creates a case next to a %s one',
    async (status) => {
      const event = newPullRequest();
      await caseOf(event, { status });

      await expect(council.docket.openCase(event)).resolves.toStrictEqual({
        caseId: expect.any(Number),
      });

      await expect(statusesOf(event)).resolves.toStrictEqual([status, 'QUEUED']);
    }
  );
});

describe('DocketService.openCase on a commit reviewed before the last one', () => {
  it('creates a case again', async () => {
    const event = newPullRequest();
    await caseOf(event, { status: 'RESOLVED_APPROVED' });
    await caseOf({ ...event, headSha: 'c'.repeat(40) }, { status: 'RESOLVED_APPROVED' });

    await expect(council.docket.openCase(event)).resolves.toStrictEqual({
      caseId: expect.any(Number),
    });

    await expect(statusesOf(event)).resolves.toStrictEqual([
      'RESOLVED_APPROVED',
      'RESOLVED_APPROVED',
      'QUEUED',
    ]);
  });
});

const outdated = { ignored: 'a newer event of this pull request was already handled' };

describe('DocketService.openCase on events that arrive out of order', () => {
  it('changes nothing for an event one second older than the last one', async () => {
    const event = newPullRequest();
    await caseOf(event);
    const before = await casesOf(event);

    await expect(
      council.docket.openCase({ ...event, headSha: 'c'.repeat(40), prUpdatedAt: at(9) })
    ).resolves.toStrictEqual(outdated);

    await expect(casesOf(event)).resolves.toStrictEqual(before);
  });
});

describe('DocketService.openCase on an event of the same second', () => {
  it('goes on', async () => {
    const event = newPullRequest();
    await caseOf(event);

    await expect(
      council.docket.openCase({ ...event, headSha: 'c'.repeat(40) })
    ).resolves.toStrictEqual({ caseId: expect.any(Number) });

    await expect(statusesOf(event)).resolves.toStrictEqual(['SUPERSEDED', 'QUEUED']);
  });
});

describe('DocketService.openCase after a repeated commit', () => {
  it('ignores a late event from between the two events of that commit', async () => {
    const event = newPullRequest();
    await council.docket.openCase({ ...event, prUpdatedAt: at(1) });
    await council.docket.openCase({ ...event, prUpdatedAt: at(3) });

    await expect(
      council.docket.openCase({ ...event, headSha: 'c'.repeat(40), prUpdatedAt: at(2) })
    ).resolves.toStrictEqual(outdated);

    await expect(statusesOf(event)).resolves.toStrictEqual(['QUEUED']);
  });
});

describe('DocketService.openCase on a case without an event time', () => {
  it('never finds the event outdated', async () => {
    const event = newPullRequest();
    await caseOf(event, { prUpdatedAt: null });

    await expect(
      council.docket.openCase({ ...event, headSha: 'c'.repeat(40), prUpdatedAt: at(0) })
    ).resolves.toStrictEqual({ caseId: expect.any(Number) });
  });
});

describe('DocketService.openCase next to a running case older than the match', () => {
  it('supersedes it and keeps the match', async () => {
    const event = newPullRequest();
    await caseOf({ ...event, headSha: 'c'.repeat(40) }, { status: 'IN_PROGRESS' });
    await caseOf(event);

    await council.docket.openCase(event);

    await expect(statusesOf(event)).resolves.toStrictEqual(['SUPERSEDED', 'QUEUED']);
  });
});

describe('DocketService.openCase called twice at once', () => {
  // Connecting on the first query would let one call finish before the other reads.
  beforeAll(async () => {
    await council.prisma.$connect();
  });

  it('gives one commit one case', async () => {
    const event = newPullRequest();

    const opened = await Promise.all([
      council.docket.openCase(event),
      council.docket.openCase(event),
    ]);

    expect(opened).toStrictEqual([
      { caseId: expect.any(Number) },
      { ignored: 'this commit already has a case' },
    ]);
    await expect(statusesOf(event)).resolves.toStrictEqual(['QUEUED']);
  });
});
