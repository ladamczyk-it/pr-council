import { Module } from '@nestjs/common';

import { CouncilModule } from '#src/council/council.module.js';

import { CasesController } from './cases.controller.js';

@Module({ imports: [CouncilModule], controllers: [CasesController] })
export class CasesModule {}
