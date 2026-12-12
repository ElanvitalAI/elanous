// COS calibration against isolated ledger, job, throughput and notification devices.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { parseLedger, type CalibrationRow } from '../../../kit/op-phase/index.js';
import { appendRow, cosTick, jobFile, liveActive, liveAgentDefs, livePhasePolicy, phaseLedgerPath, phaseTickBegin, readCapacityFields, rejectCalibration, resourcePlanRow, signResourcePlans, type CosTickDeps, type CrownCard, type OpMail } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

const at = (minute: number): Date => new Date(Date.parse('2026-12-02T06:00:00.000Z') + minute * 60_000);

function world(root: string) {
  mkdirSync(root, { recursive: true });
  setTestStateRoot(root);
  for (const dir of ['cases', 'land-graph']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'cases', 'incident.jsonl'), '');
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
  const mails: OpMail[] = [];
  const crowns: CrownCard[] = [];
  const deps: CosTickDeps = { spawnJob: () => {}, mail: m => { mails.push(m); return mails.length; }, escalate: c => { crowns.push(c); return `receipt ${c.key}`; } };
  const rows = () => parseLedger(readFileSync(phaseLedgerPath(root), 'utf8'));
  const verdict = (minute: number, lands: number, greens: number) => {
    mkdirSync(join(root, 'loops'), { recursive: true });
    appendFileSync(join(root, 'loops', 'throughput-controller.jsonl'), JSON.stringify({ at: at(minute).toISOString(), verdict: 'land-slots', lands, greens }) + '\n');
  };
  let seq = 0;
  const job = (minute: number, to: number) => {
    const n = ++seq, key = `k${n}`, id = `calibration-synth-${n}`;
    const row: CalibrationRow = { v: 1, id, type: 'calibration', at: at(minute).toISOString(), by: 'COS', why: 'synthetic', decision: 'recommended', phase: 'NORMAL',
      plans: [
        { name: '결정값(지금)', knobs: { 'TRAIN-MANAGER': { pins_active_max: 4 } }, lands: { mean: 10, sd: 1 }, greens: { mean: 6, sd: 1 }, bottleneck: 'land', seeds: [1, 2, 3, 4, 5], engine: 'sim-world/fed-org', costUsdDay: null },
        { name: 'candidate', knobs: { 'TRAIN-MANAGER': { pins_active_max: to } }, lands: { mean: 14, sd: 1 }, greens: { mean: 7, sd: 1 }, bottleneck: 'judge', seeds: [1, 2, 3, 4, 5], engine: 'sim-world/fed-org', costUsdDay: null },
      ], best: 'candidate', diff: { 'TRAIN-MANAGER': { pins_active_max: { from: 4, to } } }, targets: { landsPerHour: 20, greensPerHour: 10 } };
    mkdirSync(join(root, 'op-phase', 'jobs'), { recursive: true });
    writeFileSync(jobFile(root, key), JSON.stringify({ row, table: 'synthetic' }));
    for (const state of ['queued', 'done'] as const) appendRow(root, { v: 1, id: `job-${n}-${state}`, type: 'job', at: at(minute).toISOString(), by: 'COS', why: 'synthetic', kind: 'phase-dryrun', launchKey: key, state });
    return id;
  };
  verdict(-30, 10, 6);
  appendRow(root, resourcePlanRow(root, at(-5)));
  signResourcePlans(root, at(-5));
  return { root, mails, crowns, rows, verdict, job, tick: (minute: number) => cosTick(root, at(minute), deps) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COS-CALIBRATE-AUTO-ADOPT',
  title: 'COS calibration delegates within signed caps, escalates exceptions and reverts KPI regressions',
  async run(ctx) {
    const checks: { name: string; actual: unknown; expected: unknown }[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => { checks.push({ name, actual, expected }); ctx.recorder.event('cos.check', { name, actual, expected }); };
    try {
      const inside = world(join(ctx.universeRoot, 'inside'));
      inside.job(-1, 6); inside.tick(0); inside.tick(10);
      check('no adoption before reject window', inside.rows().filter(r => r.type === 'desired' && r.delegated).length, 0);
      inside.tick(20);
      check('inside caps after 20 minutes', inside.rows().filter(r => r.type === 'desired' && r.delegated).map(r => r.by), ['COS']);
      inside.verdict(35, 5, 2); inside.tick(50); inside.tick(60);
      check('KPI regression reverts once', [inside.rows().filter(r => r.type === 'desired' && r.revertOf).length, inside.rows().filter(r => r.type === 'verify').map(r => r.verdict), liveActive(inside.root, at(61).getTime()).active.knobs], [1, ['reverted'], {}]);
      check('no duplicate adoption or revert decision', [inside.rows().filter(r => r.type === 'desired' && r.delegated).length, inside.mails.filter(m => m.decision).length], [1, 1]);

      const confounded = world(join(ctx.universeRoot, 'confounded'));
      confounded.job(-1, 6); confounded.tick(0); confounded.tick(20);
      confounded.verdict(35, 5, 2);
      appendFileSync(join(confounded.root, 'cases', 'incident.jsonl'), JSON.stringify({
        schema: 'case-ledger/1', domain: 'incident', id: 'injected-tick-starvation', state: 'detected',
        at: at(35).toISOString(), by: 'GUARDIAN', why: 'injected tick starvation',
      }) + '\n');
      confounded.tick(50);
      check('confounded regression defers without rollback', [
        confounded.rows().filter(r => r.type === 'desired' && r.revertOf).length,
        confounded.rows().filter(r => r.type === 'verify').map(r => r.verdict),
      ], [0, ['deferred']]);

      const outside = world(join(ctx.universeRoot, 'outside'));
      outside.job(-1, 10); outside.tick(0); outside.job(9, 10); outside.tick(10); outside.tick(20);
      const expectedOutside = [0, 1, [['OP', true, '2026-12-02T06:30:00.000Z']]];
      check('outside caps: no adoption and one OP decision card', [outside.rows().filter(r => r.type === 'desired' && r.delegated).length, outside.rows().filter(r => r.type === 'op-card' && r.kind === 'decision').length, outside.mails.map(m => [m.to, m.decision, m.deadlineAt])], expectedOutside);
      outside.tick(31); outside.tick(41);
      check('unanswered decision escalates once', [outside.crowns.length, outside.rows().filter(r => r.type === 'escalation').map(r => r.to), outside.mails.length], [1, ['CROWN'], 1]);

      const rejected = world(join(ctx.universeRoot, 'rejected'));
      const id = rejected.job(-1, 6); rejected.tick(0); rejectCalibration(rejected.root, id, 'OP', 'reject in window', at(5)); rejected.tick(20); rejected.tick(30);
      check('reject in window prevents adoption', [rejected.rows().filter(r => r.type === 'desired' && r.delegated).length, rejected.mails.length], [0, 0]);

      const capacity = world(join(ctx.universeRoot, 'capacity'));
      mkdirSync(join(capacity.root, 'gate-desk'), { recursive: true });
      writeFileSync(join(capacity.root, 'gate-desk', 'events.jsonl'), [-90, -50, -20, -5].map((m, i) => JSON.stringify({ at: at(m).toISOString(), ev: 'done', key: `j${i}` })).join('\n') + '\n');
      writeFileSync(join(capacity.root, 'gate-desk', 'last-scale.json'), JSON.stringify({ lanes: [{ queued: 4, room: 2 }] }));
      capacity.verdict(-1, 12, 6);
      const defs = liveAgentDefs(livePhasePolicy());
      const desk = defs.subs.find(s => s.actor === 'GATE-DESK')!;
      const guard = defs.subs.find(s => s.actor === 'GUARDIAN')!;
      const rates = [readCapacityFields(desk, capacity.root, at(0).getTime()).rate_per_h, readCapacityFields(guard, capacity.root, at(0).getTime()).rate_per_h];
      phaseTickBegin('GATE-DESK', { scale_slots_max: 8, tick_budget_sec: 30, prio_shift_e4_evidence: 0, prio_shift_sim_scene: 0, prio_shift_phase_dryrun: 0 }, { stateRoot: capacity.root, now: at(0) }).finish();
      check('resource planner rate_per_h sources', [...rates, resourcePlanRow(capacity.root, at(1)).capacity['GATE-DESK.rate_per_h']], [3, 12, 3]);
      const failed = checks.find(c => JSON.stringify(c.actual) !== JSON.stringify(c.expected));
      return failed ? { ok: false, reason: failed.name, diff: `${failed.name}: expected ${JSON.stringify(failed.expected)}, got ${JSON.stringify(failed.actual)}` } : { ok: true };
    } finally { setTestStateRoot(null); }
  },
}];
