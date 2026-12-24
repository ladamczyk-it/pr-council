import { jest } from '@jest/globals';
import { getSharedConfigToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { Octokit } from '@octokit/rest';

import { AppModule } from '#src/app.module.js';
import { CouncilConfig } from '#src/config/council-config.dto.js';
import { OrchestratorService } from '#src/council/orchestrator.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';
import { CouncilProcessor } from '#src/queue/council.processor.js';

import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';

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
    expect(app.get(CouncilConfig).roles.attorney.tools).toStrictEqual(['read', 'grep', 'glob']);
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

  it('connects BullMQ to the test database of the test Redis', () => {
    expect(app.get(getSharedConfigToken(), { strict: false }).connection).toStrictEqual({
      host: '127.0.0.1',
      port: 6380,
      db: 1,
    });
  });

  it('uses Redis database 0 when REDIS_DB is not set', async () => {
    const testDatabase = process.env.REDIS_DB;
    delete process.env.REDIS_DB;
    let moduleRef: TestingModule | undefined;
    // This hook closes the worker, and closing a module that has none would log an error.
    const destroy = jest
      .spyOn(CouncilProcessor.prototype, 'onModuleDestroy')
      .mockResolvedValue(undefined);

    try {
      // Never initialised, so no worker or sweeper runs on database 0, which `npm run dev` uses.
      moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

      expect(moduleRef.get(getSharedConfigToken(), { strict: false }).connection).toMatchObject({
        db: 0,
      });
      const processor = moduleRef.get(CouncilProcessor);
      expect(() => processor.worker).toThrow('"Worker" has not yet been initialized');
    } finally {
      process.env.REDIS_DB = testDatabase;
      await moduleRef?.close();
      destroy.mockRestore();
    }
  });

  it('never starts a real review', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network'));

    try {
      const orchestrator = app.get(OrchestratorService);

      expect(orchestrator).not.toBeInstanceOf(OrchestratorService);
      await expect(orchestrator.run(1)).resolves.toBeUndefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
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
