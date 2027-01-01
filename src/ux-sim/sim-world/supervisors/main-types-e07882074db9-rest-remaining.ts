// MAIN-TYPES-E07882074DB9-REST-REMAINING — the case-only alias of the shipped review-pick scene is gone,
// so Main no longer reports TS1261 for that pair, and the already-delivered scene still runs.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldScenarios as delivered } from './TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const canonical = 'src/ux-sim/sim-world/supervisors/TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.ts';
const alias = 'src/ux-sim/sim-world/supervisors/test-back-shipped-plan-review-pick.ts';
const aliasTest = 'src/ux-sim/sim-world/supervisors/test-back-shipped-plan-review-pick.sim.test.ts';

function tracked(path: string): { ok: true; present: boolean } | { ok: false; reason: string } {
  const listed = spawnSync('git', ['ls-files', '--', path], { maxBuffer: 256 * 1024 * 1024, cwd: root, encoding: 'utf8' });
  if (listed.error || listed.status !== 0) {
    const detail = listed.error?.message ?? listed.stderr?.trim();
    return { ok: false, reason: `could not read git index for ${path}: ${detail && detail.length > 0 ? detail : 'unknown'}` };
  }
  return { ok: true, present: listed.stdout.split('\n').includes(path) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-E07882074DB9-REST-REMAINING',
  title: 'Case-only scene aliases no longer make Main report TS1261',
  async run(ctx) {
    const kept = tracked(canonical);
    const upper = tracked(alias);
    const upperTest = tracked(aliasTest);
    if (!kept.ok) return simWorldFailure(kept.reason, 'index-unreadable');
    if (!upper.ok) return simWorldFailure(upper.reason, 'index-unreadable');
    if (!upperTest.ok) return simWorldFailure(upperTest.reason, 'index-unreadable');
    if (!kept.present || !existsSync(resolve(root, canonical))) {
      return simWorldFailure('canonical review-pick scene is missing', 'canonical-missing');
    }
    if (upper.present || upperTest.present) {
      return simWorldFailure(
        `case-only alias still tracked: scene=${upper.present} test=${upperTest.present}`,
        'alias-still-tracked',
      );
    }
    const prior = delivered[0];
    if (!prior) return simWorldFailure('delivered review-pick scene is missing', 'delivered-missing');
    const result = await prior.run(ctx);
    if (!result.ok) return simWorldFailure(`delivered scene failed: ${result.diff ?? result.reason ?? 'not ok'}`, 'delivered-red');
    ctx.recorder.event('main-types.casing', { canonical: true, alias: false, aliasTest: false, delivered: 'green' });
    return { ok: true };
  },
}];
