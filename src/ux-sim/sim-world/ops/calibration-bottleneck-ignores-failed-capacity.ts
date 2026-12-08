// Synthetic capacity, verdict and OP decisions enter at the ledger boundary; COS still drafts and collects through the product kit.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { calibrate } from '../../../kit/op-phase/calibrate.js';
import { calibrationLag, parseLedger, type CalibrationRow, type PhaseRow } from '../../../kit/op-phase/index.js';
import { appendRow, cosTick, jobFile, liveActive, liveAgentDefs, phaseLedgerPath } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

const start = Date.parse('2026-12-07T08:00:00.000Z');
const at = (hours: number) => new Date(start + hours * 3_600_000);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CALIBRATION-BOTTLENECK-IGNORES-FAILED-CAPACITY',
  title: 'Calibration honors failed capacity and suppresses rejected repeats',
  async run(ctx) {
    const root = ctx.universeRoot;
    setTestStateRoot(root);
    try {
      mkdirSync(join(root, 'loops'), { recursive: true });
      const rows = (): PhaseRow[] => parseLedger(readFileSync(phaseLedgerPath(root), 'utf8'));
      const verdicts = () => [-4, -3, -2, -1, 0, 1, 2, 3, 4, 5].map(h => ({ at: at(h).toISOString(), verdict: 'on-target', lands: 10, greens: 5 }));
      for (const v of verdicts()) appendFileSync(join(root, 'loops', 'throughput-controller.jsonl'), JSON.stringify(v) + '\n');
      appendRow(root, { v: 1, id: 'review-capacity', type: 'capacity', at: at(-1).toISOString(), by: 'REVIEW-LOOP', why: 'synthetic scale receipt', actor: 'REVIEW-LOOP', phase: 'NORMAL', fields: { executed: 7, failed: 7, queue_age_min: 397 }, knobs: {} });
      const { policy, active } = liveActive(root, start);
      const defs = liveAgentDefs(policy);
      const draft = (hour: number) => calibrate({ policy, active, rows: rows(), subs: defs.subs, bases: defs.bases, verdicts: verdicts().filter(v => Date.parse(v.at) <= at(hour).getTime()), now: at(hour), sources: { verdicts: 'synthetic verdicts', ledger: 'synthetic ledger' },
        sim: patch => ({ lands: 10 + Number(patch.evidenceShare ?? 0) * 10, greens: 5 + Number(patch.evidenceShare ?? 0) * 5, util: { judge: 0.8, land: 0.5 }, readyEmpty: 0 }) });
      const first = draft(0).row;
      for (const hour of [-3, -2, -1]) {
        const id = `old-${hour}`;
        appendRow(root, { ...first, id, at: at(hour).toISOString(), decision: 'recommended' });
        appendRow(root, { v: 1, id: `reject-${hour}`, type: 'calibration', at: at(hour + 0.1).toISOString(), by: 'OP', why: 'no measured effect', decision: 'refused', phase: 'NORMAL', of: id });
      }
      const mails: unknown[] = [];
      for (let hour = 0; hour < 6; hour++) {
        const key = `synthetic-${hour}`;
        const out = draft(hour);
        mkdirSync(join(root, 'op-phase', 'jobs'), { recursive: true });
        writeFileSync(jobFile(root, key), JSON.stringify(out));
        for (const state of ['queued', 'done'] as const) appendRow(root, { v: 1, id: `${key}-${state}`, type: 'job', at: at(hour).toISOString(), by: 'COS', why: 'synthetic device', kind: 'phase-dryrun', launchKey: key, state });
        cosTick(root, at(hour), { spawnJob: () => {}, mail: m => { mails.push(m); return mails.length; }, escalate: () => 'synthetic' });
      }
      const current = rows();
      const actual = { bottleneck: current.filter((r): r is CalibrationRow => r.type === 'calibration' && r.decision === 'suppressed').map(r => r.bottleneck?.stage), suppressed: current.filter(r => r.type === 'calibration' && r.decision === 'suppressed').length, decisions: current.filter(r => r.type === 'op-card' && r.kind === 'decision').length, mails: mails.length };
      const expected = { bottleneck: ['review', 'review', 'review', 'review', 'review', 'review'], suppressed: 6, decisions: 0, mails: 0 };
      const everyMin = policy.calibration.everyMin;
      const lag = calibrationLag(current, everyMin, at(5).getTime());
      ctx.recorder.event('calibration.check', { actual, expected, lag, everyMin });
      if (lag.lagMin === null || lag.lagMin > everyMin || lag.lastAgeMin !== 0) {
        return { ok: false, reason: 'calibration lag after six suppressed ticks', diff: `expected lag ≤ ${everyMin} min and completion on the sixth tick, got ${JSON.stringify(lag)}` };
      }
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'calibration outcome', diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
    } finally { setTestStateRoot(null); }
  },
}];
