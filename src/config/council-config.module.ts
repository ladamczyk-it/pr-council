import { readFile } from 'node:fs/promises';

import { Global, Module } from '@nestjs/common';
import { parse } from 'yaml';

import { parseAndValidate } from '#src/common/validate-dto.js';

import { CouncilConfig } from './council-config.dto.js';

// Inject CouncilConfig itself; an invalid file stops the boot.
@Global()
@Module({
  providers: [
    {
      provide: CouncilConfig,
      useFactory: async (): Promise<CouncilConfig> =>
        parseAndValidate(
          CouncilConfig,
          parse(await readFile(process.env.COUNCIL_CONFIG_PATH ?? './council.config.yaml', 'utf8'))
        ),
    },
  ],
  exports: [CouncilConfig],
})
export class CouncilConfigModule {}
