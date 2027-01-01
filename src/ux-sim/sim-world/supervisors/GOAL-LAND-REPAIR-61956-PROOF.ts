import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldScenarios as pwaScenes } from '../land/goal-post-land-core-59350-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61956-PROOF',
  title: 'PWA host preservation and child state provenance',
  async run(ctx) {
    const check = spawnSync(process.execPath, ['test', 'src/instance/state-dir-provenance-ratchet.test.ts', '-t', 'ELANOUS_STATE_DIR 을 쓰는 파일은 ELANOUS_STATE_DIR_SOURCE 도 쓴다'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
    });
    const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
    if (check.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
      return { ok: false, diff: `State provenance ratchet failed: ${check.error?.message ?? output.slice(-2000)}` };
    }
    const scene = pwaScenes.find(item => item.id === 'GOAL-POST-LAND-CORE-59350-PROOF');
    if (!scene) return { ok: false, diff: 'PWA host preservation scene missing' };
    return scene.run(ctx);
  },
}];
