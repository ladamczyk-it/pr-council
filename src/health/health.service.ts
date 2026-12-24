import { Injectable, Logger } from '@nestjs/common';

import { checkCliStarts } from '#src/adapters/run-cli.js';
import { messageOf } from '#src/common/message-of.js';
import { CouncilConfig, type RoleConfig } from '#src/config/council-config.dto.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

type CheckResult = 'ok' | 'failed';
type Engine = RoleConfig['engine'];
type CliResults = Partial<Record<Engine, CheckResult>>;

const cliResultsLifetimeInMilliseconds = 60_000;
const databaseTimeoutInMilliseconds = 5000;

export interface HealthReport {
  /** 'ok' only when every check is 'ok'. */
  status: CheckResult;
  checks: { database: CheckResult } & CliResults;
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);
  private cliCheck?: { startedAt: number; results: Promise<CliResults> };

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: CouncilConfig
  ) {}

  async check(): Promise<HealthReport> {
    const [database, clis] = await Promise.all([this.checkDatabase(), this.rememberedClis()]);
    const checks = { database, ...clis };
    const isHealthy = Object.values(checks).every((result) => result === 'ok');

    return { status: isHealthy ? 'ok' : 'failed', checks };
  }

  private rememberedClis(): Promise<CliResults> {
    if (
      !this.cliCheck ||
      Date.now() - this.cliCheck.startedAt >= cliResultsLifetimeInMilliseconds
    ) {
      this.cliCheck = { startedAt: Date.now(), results: this.checkClis() };
    }

    return this.cliCheck.results;
  }

  private async checkDatabase(): Promise<CheckResult> {
    let timer: NodeJS.Timeout | undefined;
    // Covers a promise that never settles; a query that blocks the process also blocks the timer.
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('did not answer within 5 s')),
        databaseTimeoutInMilliseconds
      );
    });

    try {
      await Promise.race([this.prisma.$queryRaw`SELECT 1`, deadline]);

      return 'ok';
    } catch (error) {
      this.logger.error(`database check failed: ${messageOf(error)}`);

      return 'failed';
    } finally {
      clearTimeout(timer);
    }
  }

  private async checkClis(): Promise<CliResults> {
    const { prosecutor, attorney, judge } = this.config.roles;
    const engines = new Set([prosecutor, attorney, judge].map((role) => role.engine));

    return Object.fromEntries(
      await Promise.all(
        [...engines].map(async (engine) => [
          engine,
          await checkCliStarts(engine).then(
            (): CheckResult => 'ok',
            (error: unknown): CheckResult => {
              this.logger.error(`${engine} check failed: ${messageOf(error)}`);

              return 'failed';
            }
          ),
        ])
      )
    ) as CliResults;
  }
}
