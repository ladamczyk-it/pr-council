import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';

import {
  beforeEachPost,
  citation,
  claim,
  claimsAnswer,
  defense,
  evaluation,
  facts,
  fakeCouncil,
  mutatedThreads,
  token,
  verdict,
  whenPosting,
} from '../../test/helpers/fakeCouncil.js';

let council: Awaited<ReturnType<typeof fakeCouncil>>;

beforeEach(async () => {
  council = await fakeCouncil();
});

afterEach(async () => {
  await council.close();
});

const stop = new Error('the CLI stopped');

const twoClaims = () => claimsAnswer(claim('First'), claim('Second', { startLine: 11 }));

const times = (count: number, severity: string) =>
  Array.from({ length: count }, (_, index) => claim(`${severity} ${index + 1}`, { severity }));

describe('claims of turn 1', () => {
  it('become C1, C2 and so on by severity, cut to 20 with the dropped severities saved', async () => {
    const id = await council.createCase();
    council.answers.push(
      claimsAnswer(...times(2, 'NIT'), ...times(20, 'WARNING'), ...times(1, 'BLOCKER')),
      stop
    );

    await expect(council.orchestrator.run(id)).rejects.toBe(stop);

    const loaded = await council.docket.load(id);
    expect(loaded?.claims.map(({ code, title }) => `${code} ${title}`)).toStrictEqual([
      'C1 BLOCKER 1',
      ...Array.from({ length: 19 }, (_, index) => `C${index + 2} WARNING ${index + 1}`),
    ]);
    expect(loaded?.events[0].payload).toMatchObject({
      scope: {
        coverage: { full: 1, ignored: 1 },
        ignoredFiles: ['a.lock'],
        droppedSeverities: ['WARNING', 'NIT', 'NIT'],
      },
    });
  });
});

describe('the first comments', () => {
  it('puts a claim in a hunk on its line, and one just outside it on the file', async () => {
    const id = await council.createCase();
    council.answers.push(
      claimsAnswer(claim('Inside', { startLine: 14 }), claim('Outside', { startLine: 15 })),
      stop
    );

    await expect(council.orchestrator.run(id)).rejects.toBe(stop);

    expect(council.github.posts().map(({ body }) => body)).toStrictEqual([
      expect.objectContaining({ line: 14, side: 'RIGHT', path: 'src/a.ts' }),
      expect.objectContaining({ subject_type: 'file', path: 'src/a.ts' }),
    ]);
    const loaded = await council.docket.load(id);
    expect(loaded?.claims.map(({ subjectType }) => subjectType)).toStrictEqual(['line', 'file']);
    expect(loaded?.claims.map(({ githubThreadId }) => githubThreadId)).toStrictEqual(
      council.github.threads.map(({ id: threadId }) => threadId)
    );
  });
});

describe('a DISMISSED claim', () => {
  const debate = () => [
    twoClaims(),
    defense(['C1', 'DEFENDED'], ['C2', 'DEFENDED']),
    evaluation(['C1', 'DISMISSED'], ['C2', 'UPHELD']),
  ];

  // Armed at the reply's post, so the refusal hits the mutation, not the listing before it.
  const refuseResolving = () =>
    whenPosting('C1: DISMISSED', () => council.github.failGraphql('FORBIDDEN'));
  const refuseNothing = () => undefined;

  it.each([
    ['resolves its thread before the next CLI call', refuseNothing, true],
    ['goes on unresolved when GitHub refuses', refuseResolving, false],
  ])('%s', async (_name, arrange, isResolved) => {
    const id = await council.createCase();
    let seenByNextCall: unknown;
    council.answers.push(...debate(), async () => {
      const loaded = await council.docket.load(id);
      seenByNextCall = {
        resolved: mutatedThreads(council.github),
        isThreadResolved: loaded?.claims.map((row) => row.isThreadResolved),
      };
      throw stop;
    });

    arrange();

    await expect(council.orchestrator.run(id)).rejects.toBe(stop);

    expect(seenByNextCall).toStrictEqual({
      resolved: [council.github.threads[0].id],
      isThreadResolved: [isResolved, false],
    });
    expect(council.github.threads.map(({ comments }) => comments.length)).toStrictEqual([3, 3]);
    expect(council.calls.map(({ task }) => task)).toStrictEqual([
      'claims',
      'defense',
      'evaluation',
      'defense',
    ]);
  });

  it('does not resolve the thread again when the reply is published a second time', async () => {
    const id = await council.createCase();
    council.answers.push(...debate(), defense(['C2', 'CONCEDED']));
    const save = council.docket.saveTurn.bind(council.docket);
    // The fourth turn is lost, so that the third stays the latest event.
    jest
      .spyOn(council.docket, 'saveTurn')
      .mockImplementationOnce(save)
      .mockImplementationOnce(save)
      .mockImplementationOnce(save)
      .mockResolvedValueOnce(false);
    await council.orchestrator.run(id);
    council.answers.push(stop);

    await expect(council.orchestrator.run(id)).rejects.toBe(stop);

    expect(mutatedThreads(council.github)).toStrictEqual([council.github.threads[0].id]);
  });
});

describe('a CONCEDED claim', () => {
  it('keeps its thread open and is not asked about again', async () => {
    const id = await council.createCase();
    council.answers.push(
      twoClaims(),
      defense(['C1', 'CONCEDED'], ['C2', 'DEFENDED']),
      evaluation(['C2', 'UPHELD']),
      defense(['C2', 'CONCEDED']),
      verdict('Done.')
    );

    await council.orchestrator.run(id);

    expect(mutatedThreads(council.github)).toStrictEqual([]);
    expect(council.calls[2].prompt).toContain('Answer these claims: C2\n');
    expect(council.calls[3].prompt).not.toContain('"code":"C1"');
    expect(council.github.threads.map(({ comments }) => comments.length)).toStrictEqual([2, 4]);
    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_APPROVED',
      claims: [
        { status: 'CONCEDED', isThreadResolved: false },
        { status: 'CONCEDED', isThreadResolved: false },
      ],
    });
  });
});

describe('a deadlock', () => {
  const exchange = () => [defense(['C1', 'DEFENDED']), evaluation(['C1', 'UPHELD'])];

  it.each([
    [2, 3, ['claims', 'defense', 'evaluation']],
    [5, 5, ['claims', 'defense', 'evaluation', 'defense', 'evaluation']],
  ])('with max_turns %i reaches the judge after %i turns', async (maxTurns, turns, tasks) => {
    council.config.max_turns = maxTurns;
    const id = await council.createCase();
    const debated = [...exchange(), ...exchange()].slice(0, turns - 1);
    council.answers.push(
      claimsAnswer(claim('Only')),
      ...debated,
      verdict('Ruled.', ['C1', 'SUSTAINED'])
    );

    await council.orchestrator.run(id);

    expect(council.calls.map(({ task }) => task)).toStrictEqual([...tasks, 'verdict']);
    await expect(council.docket.load(id)).resolves.toMatchObject({
      currentTurn: turns + 1,
      nextRole: 'JUDGE',
      status: 'RESOLVED_APPROVED',
    });
  });
});

describe('a refused answer', () => {
  const quoting = (fields: object) => ({ citation: { ...citation, ...fields } });

  it.each([
    ['an invented quote', ['C1', 'DEFENDED', quoting({ quote: 'const invented = 1;' })]],
    ['a path outside the clone', ['C1', 'DEFENDED', quoting({ file: '../a.ts' })]],
    ['an invented quote on CONCEDED', ['C1', 'CONCEDED', quoting({ quote: 'nothing' })]],
    ['an unknown code', ['C9', 'DEFENDED']],
    ['a downgrade to the same severity', ['C1', 'MITIGATED', { proposedSeverity: 'WARNING' }]],
  ] as [string, [string, string, object?]][])(
    'with %s rejects and leaves no new event, comment or status',
    async (_name, answer) => {
      const id = await council.createCase();
      let before: unknown;
      council.answers.push(claimsAnswer(claim('Only')), async () => {
        before = await council.docket.load(id);
        return defense(answer);
      });

      await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);

      expect(before).toMatchObject({ currentTurn: 1, events: [{ turn: 1 }] });
      await expect(council.docket.load(id)).resolves.toStrictEqual(before);
      expect(council.github.posts()).toHaveLength(1);
    }
  );

  it('with an unknown code beside the asked ones refuses the evaluation', async () => {
    const id = await council.createCase();
    let before: unknown;
    council.answers.push(claimsAnswer(claim('Only')), defense(['C1', 'DEFENDED']), async () => {
      before = await council.docket.load(id);
      return evaluation(['C1', 'UPHELD'], ['C9', 'DISMISSED']);
    });

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);

    expect(before).toMatchObject({ currentTurn: 2, events: [{ turn: 1 }, { turn: 2 }] });
    await expect(council.docket.load(id)).resolves.toStrictEqual(before);
    expect(council.github.posts()).toHaveLength(2);
  });

  it.each([
    ['on a file that is not in the diff', { file: 'src/b.ts' }],
    ['with an end line before its start', { startLine: 12, endLine: 11 }],
  ])('refuses a claim %s on turn 1', async (_name, fields) => {
    const id = await council.createCase();
    council.answers.push(claimsAnswer(claim('Only', fields)));

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);

    await expect(council.docket.load(id)).resolves.toMatchObject({ claims: [], events: [] });
    expect(council.github.posts()).toStrictEqual([]);
  });
});

describe('a second run after a failure', () => {
  const rest = () => [
    defense(['C1', 'DEFENDED'], ['C2', 'CONCEDED']),
    evaluation(['C1', 'DISMISSED']),
    verdict('Done.'),
  ];
  const cliDown = new Error('the CLI is down');

  it.each([
    ['of the CLI', () => council.answers.push(twoClaims(), cliDown), 'the CLI is down'],
    [
      'of saving',
      () => {
        const save = council.docket.saveTurn.bind(council.docket);
        jest
          .spyOn(council.docket, 'saveTurn')
          .mockImplementationOnce(save)
          .mockRejectedValueOnce(new Error('the database is locked'));
        council.answers.push(twoClaims(), rest()[0]);
      },
      'the database is locked',
    ],
    [
      'between the first and second thread',
      () => {
        whenPosting('C2 (WARNING)', () => council.github.refuse(502));
        council.answers.push(twoClaims());
      },
      'post review comment failed with status 502',
    ],
  ])('%s ends with every comment once', async (_name, fail, message) => {
    const id = await council.createCase();
    fail();
    await expect(council.orchestrator.run(id)).rejects.toThrow(message);
    // Turn 1 was saved in all three, so the claims are not asked for again.
    council.answers.splice(0, council.answers.length, ...rest());

    await council.orchestrator.run(id);

    const bodies = council.github.threads.map(({ comments }) =>
      comments.map(({ body }) => /\*\*(C\d[^*]*)\*\*/.exec(body)?.[1])
    );
    expect(bodies).toStrictEqual([
      ['C1 (WARNING): First', 'C1: DEFENDED', 'C1: DISMISSED'],
      ['C2 (WARNING): Second', 'C2: CONCEDED'],
    ]);
  });
});

describe('the clone', () => {
  it('is removed after success', async () => {
    const id = await council.createCase();
    council.answers.push(claimsAnswer(), verdict('Done.'));

    await council.orchestrator.run(id);

    expect(council.git.remove.mock.calls).toStrictEqual([[council.clonePath]]);
  });

  it.each([
    ['the CLI', () => council.answers.push(stop)],
    ['the diff', () => council.git.diff.mockRejectedValueOnce(stop)],
  ])('is removed after an error of %s', async (_name, fail) => {
    const id = await council.createCase();
    fail();

    await expect(council.orchestrator.run(id)).rejects.toBe(stop);

    expect(council.git.remove.mock.calls).toStrictEqual([[council.clonePath]]);
  });
});

describe('the lock', () => {
  it('is renewed after the checkout, before the CLI starts and before each published claim', async () => {
    const id = await council.createCase();
    const longAgo = new Date('2020-01-01T00:00:00Z');
    const seen: [string, boolean][] = [];
    const age = () => council.prisma.case.update({ where: { id }, data: { lockedAt: longAgo } });
    /** Notes whether the lock was renewed since the last step, then makes it old again. */
    const note = async (step: string) => {
      const row = await council.docket.load(id);
      seen.push([step, row!.lockedAt!.getTime() > longAgo.getTime()]);
      await age();
    };
    council.git.checkout.mockImplementation(async () => {
      await age();
      return council.clonePath;
    });
    const answering = (step: string, answer: object) => async () => {
      await note(step);
      return answer;
    };
    council.answers.push(
      answering('claims', twoClaims()),
      answering('defense', defense(['C1', 'CONCEDED'], ['C2', 'CONCEDED'])),
      answering('verdict', verdict('Done.'))
    );
    beforeEachPost((path) => note(path.replace('/repos/acme/shop/pulls/7/', '')));

    await council.orchestrator.run(id);

    expect(seen).toStrictEqual([
      ['claims', true],
      ['comments', true],
      ['comments', true],
      ['defense', true],
      [expect.stringMatching(/replies$/), true],
      [expect.stringMatching(/replies$/), true],
      ['verdict', true],
      ['reviews', true],
    ]);
  });
});

describe('the token', () => {
  it('reaches the checkout and no prompt', async () => {
    const id = await council.createCase();
    council.answers.push(
      claimsAnswer(claim('Only')),
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'DISMISSED']),
      verdict('Done.')
    );

    await council.orchestrator.run(id);

    expect(council.git.checkout).toHaveBeenCalledWith(expect.objectContaining({ token }));
    expect(council.calls).toHaveLength(4);
    expect(council.calls.filter(({ prompt }) => prompt.includes(token))).toStrictEqual([]);
  });
});

describe('a case that is not run', () => {
  it.each(['RESOLVED_APPROVED', 'SUPERSEDED', 'FAILED_PERMANENT'] as const)(
    'resolves for %s with no write, CLI call or request',
    async (status) => {
      const id = await council.createCase({ status });
      const before = await council.docket.load(id);

      await council.orchestrator.run(id);

      await expect(council.docket.load(id)).resolves.toStrictEqual(before);
      expect(council.calls).toStrictEqual([]);
      expect(council.github.requests).toStrictEqual([]);
    }
  );

  it('resolves for an unknown id', async () => {
    await expect(council.orchestrator.run(-1)).resolves.toBeUndefined();

    expect(council.github.requests).toStrictEqual([]);
  });
});

describe('a turn that another worker saved first', () => {
  it('resolves and publishes nothing', async () => {
    const id = await council.createCase();
    jest.spyOn(council.docket, 'saveTurn').mockResolvedValueOnce(false);
    council.answers.push(twoClaims());

    await council.orchestrator.run(id);

    expect(council.calls).toHaveLength(1);
    expect(council.github.posts()).toStrictEqual([]);
  });
});

describe('an empty diff', () => {
  it('goes to the judge without a claims call', async () => {
    const id = await council.createCase();
    council.git.diff.mockResolvedValueOnce({ text: '', facts, files: new Map() });
    council.answers.push(verdict('Done.'));

    await council.orchestrator.run(id);

    expect(council.calls.map(({ task }) => task)).toStrictEqual(['verdict']);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_APPROVED' });
  });
});
