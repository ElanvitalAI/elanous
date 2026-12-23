import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49386-3', title: 'Release graph map describes cut-bound Windows receipts and holds',
  async run() {
    const map = readFileSync(join(import.meta.dir, '../../../../docs/manual/MANUAL-desktop-sign-publish-update.md'), 'utf8');
    assert.match(map, /desktop-win-sign.*desktop-feed-publish.*quick/);
    assert.match(map, /version.*cut\.sha/);
    assert.match(map, /invalid-receipt.*windows-held/);
    return { ok: true };
  },
}];
