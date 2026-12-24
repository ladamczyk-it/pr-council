import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';

import { HealthService } from './health.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  async check(): ReturnType<HealthService['check']> {
    const report = await this.health.check();

    if (report.status === 'failed') {
      throw new ServiceUnavailableException(report);
    }

    return report;
  }
}
