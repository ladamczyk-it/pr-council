import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { Test } from '@nestjs/testing';
import { parse } from 'yaml';

import { RetryableError } from '#src/common/retryable-error.js';
import type { CouncilConfig } from '#src/config/council-config.dto.js';
import { CouncilConfigModule } from '#src/config/council-config.module.js';

import { fakeCli, type FakeCli } from '../../test/helpers/fakeCli.js';
import { AdaptersModule } from './adapters.module.js';
import { AgyAdapter } from './agy.adapter.js';
import { ClaudeAdapter } from './claude.adapter.js';
import { AttorneyResponseDto, attorneyResponseSchema } from './dto/attorney-response.dto.js';
import { JudgeVerdictDto, judgeVerdictSchema } from './dto/judge-verdict.dto.js';
import { ProsecutorClaimsDto, prosecutorClaimsSchema } from './dto/prosecutor-claims.dto.js';
import {
  ProsecutorEvaluationDto,
  prosecutorEvaluationSchema,
} from './dto/prosecutor-evaluation.dto.js';
import { RunnerService } from './runner.service.js';

type Task = Parameters<RunnerService['run']>[0];
type Recording = ReturnType<FakeCli['readRecording']>;

const originalEnv = process.env;
const answers = {
  claims: {
    claims: [{ file: 'src/a.ts', severity: 'NIT', title: 'Name', objection: 'Unclear' }],
  },
  evaluation: { evaluations: [{ code: 'C1', status: 'UPHELD', reason: 'Still true' }] },
  defense: { responses: [{ code: 'C1', status: 'CONCEDED', argument: 'Agreed' }] },
  verdict: {
    verdicts: [{ code: 'C1', status: 'SUSTAINED', rationale: 'Proven' }],
    summary: 'The claim stands.',
  },
};

let fakes: FakeCli[] = [];
let config: CouncilConfig;

/** Fakes both CLIs, so no spec can reach a real one. */
const fakeClis = (answer: object) => {
  const claude = fakeCli('claude', {
    stdout: JSON.stringify({ is_error: false, structured_output: answer }),
  });
  const agy = fakeCli('agy', {
    stdout: JSON.stringify({ status: 'SUCCESS', structured_output: answer }),
  });
  fakes.push(claude, agy);
  process.env.PATH = [claude.directory, agy.directory, originalEnv.PATH].join(delimiter);

  return { claude, agy };
};

const run = (task: Task, prompt = 'Review this pull request') =>
  new RunnerService(config, new ClaudeAdapter(config), new AgyAdapter(config)).run(
    task,
    prompt,
    '/clones/42'
  );

const hasStarted = ({ directory }: FakeCli) => existsSync(join(directory, 'recording.json'));

describe('RunnerService', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
    config = parse(readFileSync('council.config.yaml', 'utf8')) as CouncilConfig;
  });

  afterEach(() => {
    process.env = originalEnv;
    fakes.forEach(({ directory }) => rmSync(directory, { recursive: true, force: true }));
    fakes = [];
  });

  it.each([
    ['claims', 'claude'],
    ['evaluation', 'claude'],
    ['defense', 'agy'],
    ['verdict', 'claude'],
  ] as const)("starts the %s task on %s with the project's config", async (task, engine) => {
    const clis = fakeClis(answers[task]);

    await run(task);

    expect([hasStarted(clis.claude), hasStarted(clis.agy)]).toStrictEqual([
      engine === 'claude',
      engine === 'agy',
    ]);
  });

  it.each([
    ['claims', ProsecutorClaimsDto],
    ['evaluation', ProsecutorEvaluationDto],
    ['defense', AttorneyResponseDto],
    ['verdict', JudgeVerdictDto],
  ] as const)('returns the DTO of the %s task', async (task, dto) => {
    fakeClis(answers[task]);

    const result = await run(task);

    expect(result).toBeInstanceOf(dto);
  });

  it.each([
    ['claims', 'claude', prosecutorClaimsSchema],
    ['evaluation', 'claude', prosecutorEvaluationSchema],
    ['defense', 'agy', attorneyResponseSchema],
    ['verdict', 'claude', judgeVerdictSchema],
  ] as const)('passes the schema of the %s task to the CLI', async (task, engine, schema) => {
    const clis = fakeClis(answers[task]);

    await run(task);

    const { args } = clis[engine].readRecording();
    expect(JSON.parse(args[args.indexOf('--json-schema') + 1])).toStrictEqual(schema);
  });

  it("starts the defense task on claude when the attorney's engine is claude", async () => {
    config.roles.attorney.engine = 'claude';
    const clis = fakeClis(answers.defense);

    const result = await run('defense');

    expect([hasStarted(clis.claude), hasStarted(clis.agy)]).toStrictEqual([true, false]);
    expect(result).toBeInstanceOf(AttorneyResponseDto);
  });

  it.each([
    ['claude', 'claims', ({ stdin }: Recording) => stdin],
    ['agy', 'defense', ({ args }: Recording) => args.at(-1)?.replace('-p=', '')],
  ] as const)(
    "sends %s the skill's text, an empty line, then the prompt",
    async (engine, task, readPrompt) => {
      const clis = fakeClis(answers[task]);
      const skillPath = join(clis[engine].directory, 'SKILL.md');
      writeFileSync(skillPath, 'You are a reviewer.\n');
      config.roles.prosecutor.skill_path = skillPath;
      config.roles.attorney.skill_path = skillPath;

      await run(task, 'Review this pull request');

      expect(readPrompt(clis[engine].readRecording())).toBe(
        'You are a reviewer.\n\nReview this pull request'
      );
    }
  );

  it('rejects an answer that breaks the DTO with a RetryableError naming the path', async () => {
    fakeClis({
      verdicts: [{ code: 'C1', status: 'MAYBE', rationale: 'Unsure' }],
      summary: 'Unsure',
    });

    const failure = run('verdict');

    await expect(failure).rejects.toThrow(RetryableError);
    await expect(failure).rejects.toThrow('verdicts.0.status');
  });

  it('rejects a missing skill file with a permanent error that names it', async () => {
    fakeClis(answers.verdict);
    config.roles.judge.skill_path = './skills/missing/SKILL.md';

    const failure = run('verdict');

    await expect(failure).rejects.toThrow('./skills/missing/SKILL.md');
    await expect(failure).rejects.not.toThrow(RetryableError);
  });

  it("gives the attorney the gemini-helium model in the project's config", () => {
    expect(config.roles.attorney.model).toBe('gemini-helium');
  });

  it('is provided by AdaptersModule', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CouncilConfigModule, AdaptersModule],
    }).compile();

    expect(moduleRef.get(RunnerService)).toBeInstanceOf(RunnerService);
    await moduleRef.close();
  });
});
