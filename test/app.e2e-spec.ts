import { Octokit } from '@octokit/rest';

import { CouncilConfig } from '#src/config/council-config.dto.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';

describe('application', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    process.env.GITHUB_TOKEN = 'another-token';
    app = await getApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  const createCase = () =>
    prisma.case.create({
      data: {
        repo: 'acme/shop',
        prNumber: 1,
        baseSha: 'a',
        headSha: 'b',
        headRef: 'feature',
        prTitle: 'Title',
        claims: {
          create: {
            code: 'C1',
            filePath: 'src/a.ts',
            severity: 'BLOCKER',
            title: 'Bug',
            objection: 'Because',
            githubRootCommentId: 3_000_000_000n,
          },
        },
        events: { create: { turn: 1, role: 'PROSECUTOR', payload: { claims: [] } } },
      },
      include: { claims: true, events: true },
    });

  it('loads council.config.yaml', () => {
    expect(app.get(CouncilConfig).roles.attorney.tools).toEqual(['read', 'grep', 'glob']);
  });

  it('logs in to GitHub with the test token, never the one from the environment', async () => {
    await expect(app.get(Octokit).auth()).resolves.toMatchObject({ token: 'test-token' });
  });

  it('stores a case with the default state and a GitHub id above 32 bits', async () => {
    const created = await createCase();

    expect(created).toMatchObject({ status: 'QUEUED', currentTurn: 0, nextRole: 'PROSECUTOR' });
    expect(created.claims[0]).toMatchObject({
      status: 'OPEN',
      githubRootCommentId: 3_000_000_000n,
    });
  });

  it('refuses a second event for the same turn', async () => {
    const { id } = await createCase();

    await expect(
      prisma.caseEvent.create({ data: { caseId: id, turn: 1, role: 'PROSECUTOR', payload: {} } })
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('deletes claims and events with their case', async () => {
    const { id } = await createCase();

    await prisma.case.delete({ where: { id } });

    expect(await prisma.claim.count({ where: { caseId: id } })).toBe(0);
    expect(await prisma.caseEvent.count({ where: { caseId: id } })).toBe(0);
  });
});
