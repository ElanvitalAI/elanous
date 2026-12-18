// TRAIN-SOLO-TSC-ANY-CODE-ERROR — a one-car train red on a TS7053 its own change caused in a file it does not touch (a type ripple)
// goes through the green-main probe to culprit at once: one build, no classify-red hold, no re-ride (12-16 #46892 rebuilt 4×).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { intakeBlockers } from '../../../land-graph/train/green-intake.js';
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
      // failure paths: probe = how the green-main probe answers · holdWriteFails = the ledger refuses the train.hold row
      const ride = async (code: string, mainRed = false, probe: 'answer' | 'throw' | 'unmeasured' = 'answer', holdWriteFails = false) => {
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
            if (!cars.length && probe === 'throw') throw new Error('main probe read failed');
            if (!cars.length && probe === 'unmeasured') return { verdict: 'unmeasured' as const, detail: 'main probe unreadable' };
            const red = { verdict: 'red' as const, detail: `tsc red ${code}`, signature: sigOf(code), failingFiles: [FILE] };
            return cars.length || mainRed ? red : { verdict: 'green', detail: `main ${main} green` };
          },
          async land() { return { landed: true, detail: 'landed', mergeSha: 'm1' }; },
          ledger: (e) => {
            if (holdWriteFails && e.event === 'train.hold') throw new Error('ledger write failed');
            ledger.push({ ...e, at: new Date(now).toISOString() });
          },
          predictor: () => ({ cars: {}, paths: {} }),
          freshness: { async inspect() { return { base: 'base', behind: 1, ageH: 1, conflict: false }; }, async pretsc() { return { verdict: 'green', detail: 'green' }; }, divert: () => {} },
        };
        const result = await runLandTrain([car], ports, policy, { root: mkdtempSync(join(root, 'r')) });
        return { status: result.status, ledger, culprits: result.culprits.map((c) => c.pr), mainProbes, holds: ledger.filter((e) => e.event === 'train.hold').length,
          classify: ledger.filter((e) => e.event === 'train.classify').map((e) => `${String(e.by)}:${String(e.choice)}`) };
      };
      const ts7 = await ride('TS7053');
      const ts18 = await ride('TS18004');
      const ts5 = await ride('TS5023');
      const shared = await ride('TS7053', true);
      // F1 probe read fails · F1' probe unreadable → never read as «main green»: no culprit row
      const probeThrow = await ride('TS7053', false, 'throw');
      const probeUnmeasured = await ride('TS7053', false, 'unmeasured');
      // F2 the hold row cannot be written → the run is not reported as a clean hold (status failed · no train.hold row)
      const holdLost = await ride('TS7053', false, 'unmeasured', true);
      // F3/F4 the culprit head never re-boards: the intake replay of the culprit's ledger (the serve sweep's own judge) refuses
      // the same head offered twice at once, and again after a restart that re-reads the ledger file; a new head is free.
      const ledgerFile = join(root, 'train-ledger.jsonl');
      writeFileSync(ledgerFile, ts7.ledger.map((e) => JSON.stringify(e)).join('\n') + '\n');
      const head = '0bd17f10c304';
      const receiptAt = Date.UTC(2026, 11, 16, 0, 30);
      const concurrent = intakeBlockers(ts7.ledger.map((e) => JSON.stringify(e)).join('\n'), 3, [{ pr: 46892, head, receiptAt }, { pr: 46892, head, receiptAt }]);
      const restarted = intakeBlockers(readFileSync(ledgerFile, 'utf8'), 3, [{ pr: 46892, head, receiptAt }]);
      const newHead = intakeBlockers(readFileSync(ledgerFile, 'utf8'), 3, [{ pr: 46892, head: '1ce28a90d415', receiptAt }]);
      const culpritRows = (r: { ledger: Record<string, unknown>[] }) => r.ledger.filter((e) => e.event === 'train.culprit').length;
      const holdRows = (r: { ledger: Record<string, unknown>[] }) => r.ledger.filter((e) => e.event === 'train.hold').length;
      const strip = ({ ledger: _l, ...rest }: { ledger: unknown[] } & Record<string, unknown>) => rest;
      ctx.recorder.event('observed', { ts7: strip(ts7), ts18: strip(ts18), ts5: strip(ts5), shared: strip(shared),
        probeThrow: strip(probeThrow), probeUnmeasured: strip(probeUnmeasured), holdLost: strip(holdLost),
        reride: { concurrent: [...concurrent.keys()], restarted: [...restarted.keys()], newHead: [...newHead.keys()] } });
      const checks = [
        { reason: 'solo TS7053 ripple did not probe main and blame the car without a hold', got: [ts7.mainProbes >= 1, ts7.culprits, ts7.holds, ts7.status], want: [true, [46892], 0, 'done'] },
        { reason: 'solo TS18004 ripple (r1bd must) was not blamed on the car without a hold', got: [ts18.mainProbes >= 1, ts18.culprits, ts18.holds], want: [true, [46892], 0] },
        { reason: 'a TS5xxx compiler-option error was blamed on the car', got: ts5.culprits, want: [] },
        { reason: 'a TS7053 that is red on main too was blamed on the car', got: shared.culprits, want: [] },
        { reason: 'a main probe that failed to read was taken for a green main', got: [probeThrow.culprits, culpritRows(probeThrow), probeThrow.status === 'done'], want: [[], 0, false] },
        { reason: 'an unreadable main probe was taken for a green main', got: [probeUnmeasured.culprits, culpritRows(probeUnmeasured), holdRows(probeUnmeasured)], want: [[], 0, 1] },
        { reason: 'a hold whose ledger row was not written was reported as a clean hold', got: [holdLost.status === 'done', holdRows(holdLost), holdLost.culprits], want: [false, 0, []] },
        { reason: 'the culprit head re-boarded (concurrent offer · after restart) or a new head stayed blocked',
          got: [culpritRows(ts7), concurrent.size, restarted.has(46892), newHead.size], want: [1, 1, true, 0] },
      ];
      for (const c of checks) ctx.recorder.event('done-when', { ...c, pass: JSON.stringify(c.got) === JSON.stringify(c.want) });
      const failed = checks.find((c) => JSON.stringify(c.got) !== JSON.stringify(c.want));
      return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
