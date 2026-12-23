import { diagnose, EMPTY_STATE, type CycleState } from '../../../kit/coord-homeostasis/index.js';
import { loadHomeostasisPolicy } from '../../../kit/coord-homeostasis/live.js';
import { MINUTE_MS } from '../../../kit/kpi/index.js';
import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { runSignalUnknownScene } from './signal-unknown-is-alarm.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45372-PROOF',
  title: 'Retiring a placement target preserves missing-signal alarms and landing checks',
  async run(ctx) {
    const start = new Date(ctx.seed * MINUTE_MS);
    const alarm = await runSignalUnknownScene(ctx.universeRoot, start);
    if (!alarm.ok) return alarm;

    const policy = loadHomeostasisPolicy();
    const id = ctx.scenarioId;
    const key = `host:${id}:reach`;
    const observe = (prev: CycleState, now: Date, status: string) =>
      diagnose([], prev, policy, now, null, {
        ok: true, at: now.toISOString(), rows: [{ kind: 'host', id, status }],
      });
    const down = observe(EMPTY_STATE, start, policy.infra.classes.reach.failStatus[0]!);
    const missing = observe(down.state, new Date(start.getTime() + MINUTE_MS), 'unknown');
    const later = new Date(start.getTime() + (policy.unknownAlarmMin + 2) * MINUTE_MS);
    const active = observe(missing.state, later, 'unknown');
    const retired = observe(missing.state, later, 'terminated');
    const result = {
      active: active.state.open[key]?.state,
      verification: active.state.prescriptions[key]?.state,
      retired: retired.prescriptions.find(p => p.key === key)?.state,
      open: key in retired.state.open,
      timer: key in (retired.state.unknownSince ?? {}),
    };
    ctx.recorder.event('placement.reach', result);
    if (result.active !== 'fail' || (result.verification !== 'open' && result.verification !== 'escalated') || result.retired !== 'resolved'
      || result.open || result.timer) {
      return simWorldFailure(JSON.stringify(result), 'Expected unresolved failure and clean retirement');
    }

    const head = '477c93a7df74c3f0eccb9a3c6a9ab17e5222a531';
    const receipt = { head, host: id, dir: ctx.universeRoot, rawDir: ctx.universeRoot,
      focused: ['src/harness/signal-gate.test.ts'] };
    const facts: Facts = {
      pr: { number: 45372, head, base: 'main', state: 'OPEN', draft: false, author: id,
        title: 'Repair unknown signal alarms', files: ['src/kit/coord-homeostasis/index.ts'] },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false,
    };
    const reject = (name: string) => decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name, exit: 1 }] } } }).cls;
    const outcomes = { green: decide(facts).action, red: reject('rules'), conflict: reject('merge-main') };
    ctx.recorder.event('land.repair.admission', outcomes);
    return outcomes.green === 'land' && outcomes.red === 'pregate-red' && outcomes.conflict === 'merge-conflict'
      ? { ok: true } : simWorldFailure(`Expected land, pregate-red and merge-conflict, got ${JSON.stringify(outcomes)}`);
  },
}];
