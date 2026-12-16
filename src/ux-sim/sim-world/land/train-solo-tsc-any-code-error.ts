// TRAIN-SOLO-TSC-ANY-CODE-ERROR — a one-car train red on a TS7053 its own change caused in a file it does not touch (a type ripple)
// goes through the green-main probe to culprit at once: one build, no classify-red hold, no re-ride (12-16 #46892 rebuilt 4×).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

const FILE = 'apps/desktop/src/atelier-canvas/canvas-seat.ts';
const sigOf = (code: string) => JSON.stringify([['tsc', 1, [`TSC_ERR ${FILE}(111,28): error ${code}: Element implicitly has an 'any' type`]]]);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SOLO-TSC-ANY-CODE-ERROR',
  title: 'one-car train red on its own TS7053 type ripple → culprit after one build (no hold · no re-ride); TS5xxx option error / a red shared with main is not blamed',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const root = mkdtempSync(join(ctx.universeRoot, 'train-solo-tsc'));
    try {
      const ride = async (code: string, mainRed = false) => {
        let mainProbes = 0;
        let now = Date.UTC(2026, 11, 16, 1, 0);
        const ledger: Record<string, unknown>[] = [];
        const car: Car = { pr: 46892, head: '0bd17f10c304', files: ['src/kit/studio-mcp/commands/gen3d.ts'], changedLines: 120, priorRefusals: 0, receipt: 'GREEN' };
        const ports: TrainPorts = {
          now: () => now,
          async main() { return 'main0'; },
          async build(main, cars) { return { commit: `${main} ⊕ ${cars.map((c) => c.head).join('+')}`, merged: [...cars], conflicts: [] }; },
          async check(_c, main, cars) {
            now += 1_000;
            if (!cars.length) mainProbes++;
            const red = { verdict: 'red' as const, detail: `tsc red ${code}`, signature: sigOf(code), failingFiles: [FILE] };
            return cars.length || mainRed ? red : { verdict: 'green', detail: `main ${main} green` };
          },
          async land() { return { landed: true, detail: 'landed', mergeSha: 'm1' }; },
          ledger: (e) => ledger.push(e),
          predictor: () => ({ cars: {}, paths: {} }),
          freshness: { async inspect() { return { base: 'base', behind: 1, ageH: 1, conflict: false }; }, async pretsc() { return { verdict: 'green', detail: 'green' }; }, divert: () => {} },
        };
        const result = await runLandTrain([car], ports, policy, { root: mkdtempSync(join(root, 'r')) });
        return { culprits: result.culprits.map((c) => c.pr), mainProbes, holds: ledger.filter((e) => e.event === 'train.hold').length,
          classify: ledger.filter((e) => e.event === 'train.classify').map((e) => `${String(e.by)}:${String(e.choice)}`) };
      };
      const ts7 = await ride('TS7053');
      const ts18 = await ride('TS18004');
      const ts5 = await ride('TS5023');
      const shared = await ride('TS7053', true);
      ctx.recorder.event('observed', { ts7, ts18, ts5, shared });
      const checks = [
        { reason: 'solo TS7053 ripple did not probe main and blame the car without a hold', got: [ts7.mainProbes >= 1, ts7.culprits, ts7.holds], want: [true, [46892], 0] },
        { reason: 'solo TS18004 ripple (r1bd must) was not blamed on the car without a hold', got: [ts18.mainProbes >= 1, ts18.culprits, ts18.holds], want: [true, [46892], 0] },
        { reason: 'a TS5xxx compiler-option error was blamed on the car', got: ts5.culprits, want: [] },
        { reason: 'a TS7053 that is red on main too was blamed on the car', got: shared.culprits, want: [] },
      ];
      for (const c of checks) ctx.recorder.event('done-when', { ...c, pass: JSON.stringify(c.got) === JSON.stringify(c.want) });
      const failed = checks.find((c) => JSON.stringify(c.got) !== JSON.stringify(c.want));
      return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
