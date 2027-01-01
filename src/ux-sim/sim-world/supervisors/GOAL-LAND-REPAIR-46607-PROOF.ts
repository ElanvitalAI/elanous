import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46607-PROOF',
  title: 'Absence delegation preserves the receipt and core review gates',
  async run({ universeRoot, recorder }) {
    const path = join(universeRoot, 'federation.yaml');
    writeFileSync(path, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const pr: PrInfo = {
      number: 46607, head: 'f65657c9f51a5af15534adb91a4908f77b3560fa', base: 'main', draft: false,
      state: 'OPEN', title: 'Crown absence delegation', author: 'OP', files: ['src/cli/status-cli.ts'],
    };
    const now = new Date('2026-12-16T00:00:00Z');
    // The scene's day lies inside an absence delegation; it states that window itself (scenes read no wall-clock window).
    const policy = { ...loadReviewHoldPolicy(), absenceDelegation: { id: 'scene-window', grantedAt: '2026-12-15T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z' } }; // not-policy: the scene's own window
    const landed: number[] = [];
    const observed: string[] = [];
    // Same short SHA, different full head. The tick must reject even a mis-selected receipt.
    // GATE-CODE-REVIEW-IN-ABSENCE (#47446): a PR touching the landing gate's own code needs a clearing review even inside the window.
    for (const stage of ['missing', 'stale', 'core', 'green', 'gate']) {
      const files = stage === 'gate' ? ['src/land-graph/review-hold.ts'] : pr.files;
      const tick = await tickLand({
        now: () => now, stateRoot: join(universeRoot, stage), mode: 'live', slots: 1, org: { path },
        listPrs: async () => [{ ...pr, files }], prNow: async () => ({ ...pr, files }),
        receipt: () => stage === 'missing' ? null : {
          dir: universeRoot, rawDir: universeRoot, host: 'fixture', focused: ['src/land-graph/op-auto-waiver-expire.sim.test.ts'],
          head: stage === 'stale' ? 'f65657c9f51a0000000000000000000000000000' : pr.head,
        },
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        reviewHold: () => reviewAdmission({
          pr: pr.number, head: pr.head, title: pr.title, files, labels: [], now: now.getTime(),
          landHold: null, postLand: true, pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 },
          waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'different diff' }),
          reviews: stage === 'core' ? [{
            head: pr.head, verdict: 'fail', reviewer: 'terra', at: '2026-12-15T23:00:00Z', security: 0, must: 1,
            proof: { findings: [{ class: 'core', text: 'core defect' }] },
          }] : [],
        }, policy),
        land: async () => { landed.push(pr.number); return { rc: 0, text: 'landed' }; },
        post: () => {}, record: () => {},
      });
      const d = tick.decisions[0];
      observed.push(tick.error ?? d?.cls ?? d?.action ?? 'no decision');
    }
    recorder.event('land.absence.receipt', { observed, landed });
    const expected = ['no-receipt', 'no-receipt', 'review-must-fix', 'land', 'review-required'];
    return observed.every((v, i) => v === expected[i]) && landed.length === 1 && landed[0] === 46607
      ? { ok: true } : { ok: false, reason: 'Unexpected landing decisions', diff: JSON.stringify({ observed, landed }) };
  },
}];
