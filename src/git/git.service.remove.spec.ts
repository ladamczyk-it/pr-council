import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';

import type { CouncilConfig } from '#src/config/council-config.dto.js';

// `rm` never runs for real here: a broken guard would delete every clone on the machine.
const rm = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
const actual = await import('node:fs/promises');
jest.unstable_mockModule('node:fs/promises', () => ({ ...actual, rm }));
const { GitService } = await import('./git.service.js');

describe('GitService remove', () => {
  it('keeps /tmp/pr-council itself and warns', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = new GitService({} as CouncilConfig);

    // Proves the mock is wired in before the root is passed.
    await service.remove('/tmp/pr-council/case-900000001-x');
    expect(rm).toHaveBeenCalledTimes(1);
    rm.mockClear();

    await expect(service.remove('/tmp/pr-council')).resolves.toBeUndefined();

    expect(rm).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
