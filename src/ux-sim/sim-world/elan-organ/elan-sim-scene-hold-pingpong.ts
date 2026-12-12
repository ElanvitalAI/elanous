import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import type { TraceRow } from '../../elan-sim/detectors.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-SCENE-HOLD-PINGPONG',
  title: 'Coalition hold pingpong alarms once per cell after three round trips',
  async run(ctx) {
    const cases = [
      { name: 'split-1-two', subjects: ['SPLIT-1', 'SPLIT-1'], expected: [] },
      { name: 'hand-04-two', subjects: ['HAND-04', 'HAND-04'], expected: [] },
      { name: 'split-1-three', subjects: ['SPLIT-1', 'SPLIT-1', 'SPLIT-1'], expected: [[6, 'pingpong', 'SPLIT-1', ['DSP', 'RUN-DOCTOR']]] },
      { name: 'hand-04-three', subjects: ['HAND-04', 'HAND-04', 'HAND-04'], expected: [[6, 'pingpong', 'HAND-04', ['DSP', 'RUN-DOCTOR']]] },
      { name: 'distinct-cells', subjects: ['SPLIT-1', 'HAND-04', 'CELL-3'], expected: [] },
    ];
    for (const { name, subjects, expected } of cases) {
      const trace = subjects.flatMap<TraceRow>((subject, i) => [
        { t: 2 * i + 1, from: 'RUN-DOCTOR', to: 'DSP', verb: 'hold', subject },
        { t: 2 * i + 2, from: 'DSP', to: 'RUN-DOCTOR', verb: 'unhold', subject },
      ]);
      const ledger = join(ctx.universeRoot, `${name}.yaml`);
      writeFileSync(ledger, stringify({
        schema: 'elan-sim-scene@1',
        id: ctx.scenarioId,
        agent: 'federation',
        assumptions: { seed: ctx.seed, clock: '2026-12-11T23:00:00+09:00', llm: 'stub' },
        trace,
        expect: expected.length
          ? [{ kind: 'alarm', alarm: 'pingpong', tick: 6, count: 1 }]
          : [{ kind: 'alarm', alarm: 'pingpong', none: true }],
      }));

      const { receipt, errors } = await runElanSimFile(ledger, 'federation');
      const alarms = receipt?.alarms.map(a => [a.t, a.alarm, a.subject, a.actors]);
      ctx.recorder.event('coalition.pingpong', { name, rows: trace.length, alarms });
      if (receipt?.verdict !== 'pass' || !isDeepStrictEqual(alarms, expected)) {
        return { ok: false, diff: `${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(alarms ?? errors)}` };
      }
    }
    return { ok: true };
  },
}];
