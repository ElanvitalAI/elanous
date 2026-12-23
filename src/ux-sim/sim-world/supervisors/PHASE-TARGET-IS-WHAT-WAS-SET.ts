// 12-23 replay of the phase ledger: the CEO's 50 lands/h stood in the newest rows, an adopted calibration of 13 two days below them, and
// every organ worked to 13. The same hour a calibration with no named bottleneck asked OP to move a knob.
//   SET      the newest decision is the target, also when its number is the standing one
//   ADOPT    adopting a calibration moves its knob and leaves the target alone
//   NO-CAUSE a calibration that cannot name the bottleneck writes its row and sends no card; one that names it still does
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { calibrate } from '../../../kit/op-phase/calibrate.js';
import { adoptCalibration, appendRow, cosTick, jobFile, liveActive, liveAgentDefs, liveTargetsInForce, readRows, standingTargets } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T05:00:00.000Z');
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHASE-TARGET-IS-WHAT-WAS-SET', title: 'The target in force is the newest one set, and no card asks for a knob without a named bottleneck',
  async run(ctx) {
    const root = ctx.universeRoot;
    setTestStateRoot(root);
    try {
      const until = '2027-02-28T14:59:00.000Z';
      const set = (hours: number, by: string, landsPerHour: number, greensPerHour: number) => appendRow(root, { v: 1, id: `desired-${by}-${-hours}`, type: 'desired', at: at(hours), by, why: 'replay', phase: 'ACCEL',
        targets: { landsPerHour, greensPerHour }, budgets: {}, until, expiresAt: until, decision: 'approved' });
      set(-52, 'OP', 13, 9);
      set(-37, 'OP', 50, 20);
      set(-25, 'COS', 50, 20);
      const inForce = () => liveTargetsInForce(standingTargets(), root, NOW);
      const target = inForce();

      const { policy, active } = liveActive(root, NOW);
      const defs = liveAgentDefs(policy);
      const cards: string[] = [];
      const draft = (key: string, verdict: string) => {
        const out = calibrate({ policy, active, rows: readRows(root), subs: defs.subs, bases: defs.bases, now: new Date(NOW), sources: { verdicts: 'replay', ledger: 'replay' },
          verdicts: [-3, -2, -1].map(h => ({ at: at(h), verdict, lands: 20, greens: 3 })),
          sim: patch => ({ lands: 13 + Number(patch.evidenceShare ?? 0) * 10, greens: 9 + Number(patch.evidenceShare ?? 0) * 5, util: { judge: 0.8, land: 0.5 }, readyEmpty: 0 }) });
        mkdirSync(join(root, 'op-phase', 'jobs'), { recursive: true });
        writeFileSync(jobFile(root, key), JSON.stringify(out));
        for (const state of ['queued', 'done'] as const) appendRow(root, { v: 1, id: `${key}-${state}`, type: 'job', at: at(0), by: 'COS', why: 'replay', kind: 'phase-dryrun', launchKey: key, state });
        const before = cards.length;
        cosTick(root, new Date(NOW), { spawnJob: () => {}, mail: m => { cards.push(JSON.stringify(m)); return cards.length; }, escalate: () => 'replay' });
        return { row: out.row, cards: cards.length - before };
      };
      const blank = draft('blank', 'measured');
      const named = draft('named', 'green-judge');
      const rec = named.row;
      const adopted = adoptCalibration(root, rec.id, 'OP', new Date(NOW + 60_000));

      const got = { target, blank: [blank.row.bottleneck?.stage, blank.row.decision, blank.cards], named: [rec.bottleneck?.stage, rec.decision, named.cards],
        proposed: (rec.targets?.landsPerHour ?? 0) < 50, adopted: adopted.targets, after: inForce(), moved: Object.keys(rec.diff ?? {}).length > 0 };
      const want = { target: { landsPerHour: 50, greensPerHour: 20 }, blank: ['?', 'suppressed', 0], named: ['judge', 'recommended', 1],
        proposed: true, adopted: { landsPerHour: 50, greensPerHour: 20 }, after: { landsPerHour: 50, greensPerHour: 20 }, moved: true };
      ctx.recorder.event('phase-target', got);
      return Bun.deepEquals(got, want) ? { ok: true } : { ok: false, reason: 'phase target', diff: `expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}` };
    } finally { setTestStateRoot(null); }
  },
}];
