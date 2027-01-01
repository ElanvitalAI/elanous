// BODY-WRAP-FRONT-NO-SEAT — Two consecutive seat-unavailability outcomes escalate with the blocking limit's name.
// Drives the real entry points (runGoalFlow + runBodyWrap over graphs/goal-flow/goal-to-main.yaml and body-wrap.yaml)
// with synthetic seat-unavailability outcomes on `place` and verifies escalation to `up` / `person` with the blocking limit.
import assert from 'node:assert/strict';
import { type FlowPorts, type FlowRow } from '../../../land-graph/goal-flow/index.js';
import { runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import { runBodyWrap, type WrapAct, type WrapRow } from '../../../worker/body-wrap.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ALL_ACTS: readonly WrapAct[] = ['body', 'retry', 'seat', 'prepare', 'continue', 'evidence', 'collect'];
const SEAT_ERRORS = ['no room', 'no remote slot', 'saturated'] as const;

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const wrapRows: WrapRow[] = [];
  const asks: string[] = [];
  const repairSteps: { code: string; act: WrapAct }[] = [];
  let placeCalls = 0;
  let clock = Date.parse('2026-12-23T07:00:00.000Z');

  // 1. Direct real entry point: runBodyWrap
  const direct = await runBodyWrap({
    acts: ALL_ACTS,
    now: () => clock,
    turns: () => repairSteps.length,
    record: row => wrapRows.push(row),
    step: async name => {
      if (name !== 'place') return null;
      return SEAT_ERRORS[Math.min(placeCalls++, SEAT_ERRORS.length - 1)]!;
    },
    repair: async (refusal, ask) => {
      repairSteps.push({ code: refusal.code, act: refusal.act });
      asks.push(ask);
      clock += 60_000;
      return null;
    },
  });

  const decideRow = wrapRows.find(r => r.step === 'decide' && r.outcome === 'limit');
  assert.equal(direct.ok, false, 'body-wrap must not succeed when seats remain unavailable');
  assert.equal(direct.run.path.at(-1), 'up', 'body-wrap must escalate to up');
  assert.equal(direct.limit, 'same', 'blocking limit must be same');
  assert.equal(direct.repairs, 2, 'must try seat repair twice before escalating');
  assert.equal(direct.refusal?.code, 'no-seat', 'refusal code must be no-seat');
  assert.deepEqual(
    repairSteps,
    [{ code: 'no-seat', act: 'seat' }, { code: 'no-seat', act: 'seat' }],
    'both repairs must be seat repairs for no-seat',
  );
  assert.match(asks[1] ?? '', /Tried before: no-seat: seat/, 'second repair ask must carry prior failure');
  assert.match(
    direct.why,
    /^limit reached: «seat» 2 times for no-seat/,
    'escalation why must name the blocking limit',
  );
  assert.equal(decideRow?.limit, 'same', 'decide row must record blocking limit name');
  assert.equal(decideRow?.code, 'no-seat', 'decide row must record no-seat');

  // 2. Real goal-flow entry point wrapping runBodyWrap: runGoalFlow
  const flowRows: FlowRow[] = [];
  const flowWrapRows: WrapRow[] = [];
  let flowPlaceCalls = 0;
  let flowClock = Date.parse('2026-12-23T08:00:00.000Z');
  const flowPorts: FlowPorts = {
    implemented: async () => { throw new Error('implemented() must not be called when wrap escalates'); },
    headOf: async () => '1'.repeat(40),
    gate: async () => ({ ok: true, evidence: 'pass' }),
    repair: async () => null,
    seats: async () => {},
    landed: async () => ({ ok: true, landed: false, evidence: '' }),
    confirm: async () => ({ ok: true, evidence: '' }),
    rows: () => flowRows,
    record: row => { flowRows.push(row); },
    now: () => flowClock,
    sleep: async ms => { flowClock += ms; },
    wrap: {
      acts: ALL_ACTS,
      now: () => flowClock,
      turns: () => flowWrapRows.filter(r => r.step === 'repair').length,
      record: row => flowWrapRows.push(row),
      step: async name => (name === 'place' ? SEAT_ERRORS[Math.min(flowPlaceCalls++, SEAT_ERRORS.length - 1)]! : null),
      repair: async () => { flowClock += 60_000; return null; },
    },
  };

  const flow = await runGoalFlow(flowPorts, true);
  const implRefusal = flowRows.find(r => r.node === 'implement' && r.outcome === 'red');
  const wrapDecide = flowRows.find(r => r.node === 'wrap:decide' && r.outcome === 'limit');

  assert.equal(flow.green, false, 'goal-flow must not be green when wrap escalates');
  assert.equal(flow.run.path.at(-1), 'person', 'goal-flow must escalate to person');
  assert.equal(implRefusal?.code, 'no-seat', 'goal-flow implement refusal code must be no-seat');
  assert.match(
    implRefusal?.why ?? '',
    /^limit reached: «seat» 2 times for no-seat/,
    'goal-flow refusal why must name the blocking limit',
  );
  assert.equal(wrapDecide?.code, 'no-seat', 'goal-flow must record wrap:decide limit row');

  ctx.recorder.event('body-wrap-front-no-seat', {
    repairs: direct.repairs,
    limit: direct.limit,
    end: direct.run.path.at(-1),
    flowEnd: flow.run.path.at(-1),
  });
  ctx.recorder.event('simkit.metric', {
    tasks: 1,
    completed: 0,
    hints: 0,
    calls: placeCalls,
    costUsd: 0,
    timeMs: clock - Date.parse('2026-12-23T07:00:00.000Z'),
  });

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BODY-WRAP-FRONT-NO-SEAT',
    title: "Two consecutive seat-unavailability outcomes escalate with the blocking limit's name",
    run,
  },
];
