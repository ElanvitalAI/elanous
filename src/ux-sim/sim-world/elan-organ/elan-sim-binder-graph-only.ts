import assert from 'node:assert/strict';
import { elanSimBodyRuns, runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-BINDER-GRAPH-ONLY',
  title: 'Graph-only gate desk runs its real planner',
  async run(ctx) {
    const parsed = parseElanSimScene(`schema: elan-sim-scene@1
id: GRAPH-ONLY-GATE-DESK
title: Graph only gate desk
agent: gate-desk
assumptions: { seed: 1, clock: "2026-12-12T03:00:00Z", llm: stub }
world: { job_kind: sim-scene, queued: 0, room: 1 }
ticks:
  - { wake: false }
  - { wake: true }
expect:
  - { kind: tick-stop, none: true }
`);
    assert.ok(parsed.scene, parsed.errors.join('\n'));
    const before = elanSimBodyRuns.n;
    const result = await runElanSimScene(parsed.scene, { universeRoot: ctx.universeRoot });
    assert.equal(result.verdict, 'pass', result.reason ?? 'unexpected verdict');
    assert.equal(result.kind, 'gate-desk.scale');
    assert.deepEqual(result.ticks.map(t => t.woke), [false, true]);
    assert.equal(elanSimBodyRuns.n - before, 1);
    assert.equal(result.ticks[0]!.kpi.value, null);
    assert.equal(result.ticks[1]!.kpi.value, 0);
    assert.match(result.ticks[1]!.judgement, /cheap-check: empty/);
    ctx.recorder.event('gate-desk.graph-only', { verdict: result.verdict, ticks: result.ticks.length });
    return { ok: true };
  },
}];
