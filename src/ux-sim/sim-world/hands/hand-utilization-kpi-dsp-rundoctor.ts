// Exercise the shipped stage gatherer, table and self-breach doors in an isolated universe.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as frontScene } from '../supervisors/STAGE-CAPACITY-FRONT-RED.js';
import { selfBreachTick, loadSelfAuthority, loadSelfBreachPolicy } from '../../../kit/elan-organ/self-breach-act.js';
import { idleHandClaimForLever } from '../../../kit/stage-capacity/levers.js';
import { readLatestTable, stageFlowRead } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-UTILIZATION-KPI-DSP-RUNDOCTOR',
  title: 'Working hands drive supervisor levers',
  async run(ctx) {
    const result = await frontScene[0]!.run(ctx);
    if (!result.ok) return result;
    const root = join(ctx.universeRoot, 'act');
    const now = new Date('2026-12-18T04:01:00.000Z');
    const table = readLatestTable(root, now.getTime(), 30)!;
    const flow = (actor: string, kpi: string) => stageFlowRead(root, actor, kpi, now);
    const policy = loadSelfBreachPolicy();
    const check = (ok: boolean, message: string) => { if (!ok) throw new Error(message); };
    try {
      check(JSON.stringify(flow('DSP', 'idle_with_work')) === JSON.stringify({ kpi: 'idle_with_work', dir: 'at_most', value: 9, target: 2 }), 'DSP idle threshold');
      const ratio = flow('RUN-DOCTOR', 'working_hand_ratio');
      check(ratio?.value === 0.25 && ratio.target === 1 && ratio.dir === 'at_least', 'RUN-DOCTOR working ratio');
      check(table.organs.some(o => o.actor === 'DSP' && o.kpi === 'impl_throughput'), 'implementation throughput');
      check(policy.actors.DSP?.kpi === 'idle_with_work' && policy.actors['RUN-DOCTOR']?.kpi === 'working_hand_ratio', 'door KPIs');
      check(loadSelfAuthority('tc', 'assign')?.undo === 'eln release checklist unassign <cell>' && loadSelfAuthority('tc', 'assign')?.owner === 'DSP', 'DSP authority and undo');
      check(loadSelfAuthority('tc', 'relaunch')?.owner === 'RUN-DOCTOR', 'RUN-DOCTOR authority');
      // Separate copies avoid the preceding successful pulls' settle windows.
      const copy = (name: string) => { const dest = join(ctx.universeRoot, name); cpSync(root, dest, { recursive: true }); rmSync(join(dest, 'elan'), { recursive: true, force: true }); return dest; };
      const stale = copy('stale-hands');
      const later = new Date('2026-12-18T04:31:00.000Z');
      let calls = 0;
      const fake = { pull: () => { calls++; return { ok: true, why: 'unexpected' }; } };
      for (const [actor, kpi, lever] of [['DSP', 'idle_with_work', 'idle-hand-claim-for'], ['RUN-DOCTOR', 'working_hand_ratio', 'assigner-relaunch']]) {
        const r = selfBreachTick({ stateRoot: stale, actor: actor!, now: later, flow: stageFlowRead(stale, actor!, kpi!, later), levers: { [lever!]: fake } });
        check(r.flow === null && r.pulled.length === 0 && !r.escalated, 'stale table must not act');
      }
      check(calls === 0, 'stale table called a lever');
      const empty = copy('no-idle-seats');
      const path = join(empty, 'stage-capacity', 'latest.json');
      const modified = JSON.parse(readFileSync(path, 'utf8'));
      modified.aux.idle_with_work_seats = [];
      writeFileSync(path, JSON.stringify(modified));
      const lever = idleHandClaimForLever({ table: d => readLatestTable(empty, d.getTime(), 30), maxPerPull: 5, claimFor: () => { throw new Error('no seat'); }, post: () => 1 });
      const failed = selfBreachTick({ stateRoot: empty, actor: 'DSP', now, flow: stageFlowRead(empty, 'DSP', 'idle_with_work', now), levers: { 'idle-hand-claim-for': lever } });
      check(failed.failed[0]?.why.includes('no idle-with-work seat') === true && failed.escalated !== null && failed.pulled.length === 0, 'missing seats must fail and escalate');
      // Also confirm no lever available escalates for RUN-DOCTOR.
      const noLever = copy('no-rundoctor-lever');
      const escalated = selfBreachTick({ stateRoot: noLever, actor: 'RUN-DOCTOR', now, flow: stageFlowRead(noLever, 'RUN-DOCTOR', 'working_hand_ratio', now), levers: {} });
      check(escalated.escalated !== null && escalated.skipped.some(s => s.why.includes('not wired')), 'unwired lever must escalate');
      ctx.recorder.event('hand-utilization', { idle: 9, ratio: 0.25, staleActions: calls, emptyEscalated: true });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e), String(e)); }
  },
}];
