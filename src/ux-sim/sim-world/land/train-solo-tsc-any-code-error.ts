import { readFile } from 'node:fs/promises';
// TRAIN-SOLO-TSC-ANY-CODE-ERROR — a one-car train red on a TS7053 its own change caused in a file it does not touch (a type ripple)
// goes through the green-main probe to culprit at once: one build, no classify-red hold, no re-ride (12-16 #46892 rebuilt 4×).
import { mkdtempSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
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
        const runRoot = mkdtempSync(join(root, 'r'));
        const ledgerFile = join(runRoot, 'train-ledger.jsonl');
        let builds = 0;
        let mainProbes = 0;
        let holdAttempts = 0;
        let now = Date.UTC(2026, 11, 16, 1, 0);
        const ledger: Record<string, unknown>[] = [];
        const car: Car = { pr: 46892, head: '0bd17f10c304', files: probe === 'unmeasured' || code === 'TS5023' ? [FILE] : ['src/kit/studio-mcp/commands/gen3d.ts'], changedLines: 120, priorRefusals: 0, receipt: 'GREEN' };
        const ports: TrainPorts = {
          now: () => now,
          async main() { return 'main0'; },
          async build(main, cars) { builds++; return { commit: `${main} ⊕ ${cars.map((c) => c.head).join('+')}`, merged: [...cars], conflicts: [] }; },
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
            if (e.event === 'train.hold') holdAttempts++;
            if (holdWriteFails && e.event === 'train.hold') throw new Error('ledger write failed');
            const row = { ...e, at: new Date(now).toISOString() };
            appendFileSync(ledgerFile, JSON.stringify(row) + '\n');
            ledger.push(row);
          },
          predictor: () => ({ cars: {}, paths: {} }),
          freshness: { async inspect() { return { base: 'base', behind: 1, ageH: 1, conflict: false }; }, async pretsc() { return { verdict: 'green', detail: 'green' }; }, divert: () => {} },
        };
        const result = await runLandTrain([car], ports, policy, { root: runRoot });
        const trace = ledger.filter(e => ['train.check', 'train.main-probe', 'train.culprit'].includes(String(e.event)))
          .map(e => e.event === 'train.main-probe' ? e.verdict : e.event);
        return { status: result.status, ledger, ledgerFile, builds, mainProbes, holdAttempts, trace,
          culpritRows: ledger.filter(e => e.event === 'train.culprit').length,
          culpritHeads: ledger.filter(e => e.event === 'train.culprit').map(e => [e.pr, e.head]),
          classifyHolds: ledger.filter(e => e.event === 'train.hold' && String(e.why).includes('classify-red')).length,
          culprits: result.culprits.map((c) => c.pr), holds: ledger.filter((e) => e.event === 'train.hold').length,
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
      const head = '0bd17f10c304';
      const receiptAt = Date.UTC(2026, 11, 16, 0, 30);
      const cap = policy.intake.greenReadmitCap!;
      const replay = (log: string, offered: string) => intakeBlockers(log, cap, [{ pr: 46892, head: offered, receiptAt }]).has(46892);
      // Independent reads keep two offers of the same PR from collapsing into one Map key.
      const offer = async () => replay(await readFile(ts7.ledgerFile, 'utf8'), head);
      const concurrent = await Promise.all([offer(), offer()]);
      const restarted = replay(readFileSync(ts7.ledgerFile, 'utf8'), head);
      const newHead = replay(readFileSync(ts7.ledgerFile, 'utf8'), '1ce28a90d415');
      const culpritRows = (r: { ledger: Record<string, unknown>[] }) => r.ledger.filter((e) => e.event === 'train.culprit').length;
      const strip = ({ ledger: _l, ledgerFile: _file, ...rest }: { ledger: unknown[] } & Record<string, unknown>) => rest;
      ctx.recorder.event('observed', { ts7: strip(ts7), ts18: strip(ts18), ts5: strip(ts5), shared: strip(shared),
        probeThrow: strip(probeThrow), probeUnmeasured: strip(probeUnmeasured), holdLost: strip(holdLost),
        reride: { concurrent, restarted, newHead, rides: [...concurrent, restarted].filter(blocked => !blocked).length } });
      const checks = [
        ...[ts7, ts18].map((r, i) => ({
          reason: `solo ${i ? 'TS18004' : 'TS7053'} must be attributed immediately after green main`,
          got: [r.builds, r.mainProbes, r.trace, r.culprits, r.culpritRows, r.culpritHeads, r.holds, r.status],
          want: [1, 1, ['green', 'train.check', 'train.culprit'], [46892], 1, [[46892, head]], 0, 'done'],
        })),
        { reason: 'compiler option blamed', got: [ts5.status, ts5.culprits, culpritRows(ts5)], want: ['done', [], 0] },
        { reason: 'shared red blamed', got: [shared.trace, shared.culprits, shared.status], want: [['red', 'train.check'], [], 'done'] },
        { reason: 'probe exception ignored', got: [probeThrow.mainProbes, probeThrow.culprits, culpritRows(probeThrow), probeThrow.status === 'done'], want: [1, [], 0, false] },
        { reason: 'unreadable probe must hold', got: [probeUnmeasured.trace, probeUnmeasured.culprits, probeUnmeasured.holds, probeUnmeasured.classifyHolds, probeUnmeasured.status],
          want: [['unmeasured', 'train.check'], [], 1, 1, 'done'] },
        { reason: 'lost hold must fail', got: [holdLost.holdAttempts, holdLost.status, holdLost.holds, holdLost.culprits, culpritRows(holdLost)], want: [1, 'failed', 0, [], 0] },
        { reason: 'only the culprit head must be blocked', got: [concurrent, restarted, newHead], want: [[true, true], true, false] },
      ];
      for (const c of checks) ctx.recorder.event('done-when', { ...c, pass: JSON.stringify(c.got) === JSON.stringify(c.want) });
      const failed = checks.find((c) => JSON.stringify(c.got) !== JSON.stringify(c.want));
      return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
