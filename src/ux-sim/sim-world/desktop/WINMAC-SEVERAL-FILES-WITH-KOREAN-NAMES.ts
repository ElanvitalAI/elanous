import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-SEVERAL-FILES-WITH-KOREAN-NAMES',
  title: 'Five Korean named files cross Windows and Mac',
  async run(ctx) {
    const service = createScreenEntryService({ platform: () => 'darwin', stateRoot: () => join(ctx.universeRoot, 'state') });
    const result = await service.prepare(
      { sessionId: 'scene', isLocalDesktop: true, isOperator: true },
      { app: 'Excel', say: 'Windows 에서 이 폴더의 견적서 다섯 개를 처리하고 Mac 으로 결과를 돌려줘' },
    );
    assert.ok(Array.isArray(result.files) && result.files.length === 5,
      `Expected the start card to list all five names, sizes and digests; observed ${JSON.stringify(result)}`);
    return { ok: true };
  },
}];
