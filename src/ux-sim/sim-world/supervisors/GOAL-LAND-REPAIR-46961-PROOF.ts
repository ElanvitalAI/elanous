import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46961-PROOF',
  title: 'Capture repair requires a green receipt for the exact head',
  async run({ universeRoot, recorder }) {
    const path = join(universeRoot, 'federation.yaml');
    writeFileSync(path, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    // Synthetic repaired head shares the owner head prefix to exercise full SHA matching.
    const pr: PrInfo = {
      number: 46961, head: '6ea71a26e72a5af15534adb91a4908f77b3560fa', base: 'main', draft: false,
      state: 'OPEN', title: 'RTCU automatic capture', author: 'OP', files: ['src/land-graph/win-scenario-runner.ts'],
    };
    const now = new Date('2026-12-16T00:00:00Z');
    const landed: number[] = [];
    const observed: string[] = [];
    // Same short SHA, different full head. The tick must reject even a mis-selected receipt.
    for (const stage of ['missing', 'stale', 'conflict', 'red', 'green']) {
      const tick = await tickLand({
        now: () => now, stateRoot: join(universeRoot, stage), mode: 'live', slots: 1, org: { path },
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => stage === 'missing' ? null : {
          dir: universeRoot, rawDir: universeRoot, host: 'fixture', focused: ['src/land-graph/win-scenario-runner.test.ts'],
          ...(stage === 'conflict' || stage === 'red' ? {
            red: { failed: [{ name: stage === 'conflict' ? 'merge-main' : 'changed-tsc', exit: 1 }] },
          } : {}),
          head: stage === 'stale' ? '6ea71a26e72a283bab72dc160bafc4a1ac8fdae3' : pr.head,
        },
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { landed.push(pr.number); return { rc: 0, text: 'landed' }; },
        post: () => {}, record: () => {},
      });
      const d = tick.decisions[0];
      observed.push(tick.error ?? d?.cls ?? d?.action ?? 'no decision');
    }
    recorder.event('land.capture.receipt', { observed, landed });
    const expected = ['no-receipt', 'no-receipt', 'merge-conflict', 'pregate-red', 'land'];
    return observed.every((v, i) => v === expected[i]) && landed.length === 1 && landed[0] === 46961
      ? { ok: true } : { ok: false, reason: 'Unexpected landing decisions', diff: JSON.stringify({ observed, landed }) };
  },
}];
