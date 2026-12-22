import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { checkChangedDocs } from '../../../../scripts/docs-umbrella-sync.js';
import { simWorldScenarios as union } from '../elan-organ/union-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-UNION-UMBRELLA-0424-PROOF',
  title: 'M5 umbrella routes to evidence and preserves the live completion boundary',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const path = 'docs/conductor/M5-UNION-UMBRELLA.md';
    const memo = readFileSync(resolve(root, path), 'utf8');
    const hub = readFileSync(resolve(root, 'docs/conductor/CONDUCTOR.md'), 'utf8');
    assert.deepEqual(checkChangedDocs([path], hub, () => memo), []);
    for (const link of memo.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      assert.ok(existsSync(resolve(root, dirname(path), link[1]!)), `Missing evidence: ${link[1]}`);
    }
    ctx.recorder.event('m5.umbrella-routed', { cell: 'M5-UNION-UMBRELLA-0424', path });
    return union[0]!.run(ctx);
  },
}];
