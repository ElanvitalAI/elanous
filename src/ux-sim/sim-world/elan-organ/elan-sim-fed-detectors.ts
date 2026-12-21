import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import type { AlarmKind, TraceRow } from '../../elan-sim/detectors.js';
import { ELAN_SIM_POLICY_FILE, REPO_ROOT } from '../../elan-sim/policy.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import type { SimWorldScenario } from '../types.js';

type AlarmFacts = readonly [number, AlarmKind, string, readonly string[]];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-FED-DETECTORS',
  title: 'Federation detector alarms follow the shared YAML policy',
  async run(ctx) {
    const trace: TraceRow[] = [
      { t: 1, from: 'DSP', to: 'RUN-DOCTOR', verb: 'hold', subject: 'HAND-04' },
      { t: 2, from: 'RUN-DOCTOR', to: 'DSP', verb: 'unhold', subject: 'HAND-04' },
      { t: 3, from: 'DSP', to: 'RUN-DOCTOR', verb: 'hold', subject: 'HAND-04' },
      { t: 4, from: 'RUN-DOCTOR', to: 'DSP', verb: 'unhold', subject: 'HAND-04' },
      { t: 5, from: 'DSP', to: 'RUN-DOCTOR', verb: 'hold', subject: 'HAND-04' },
      { t: 6, from: 'RUN-DOCTOR', to: 'DSP', verb: 'unhold', subject: 'HAND-04' },
      { t: 1, from: 'TRAIN-MANAGER', to: 'JUD', verb: 'wait', subject: 'LAND-1' },
      { t: 2, from: 'JUD', to: 'TRAIN-MANAGER', verb: 'wait', subject: 'LAND-1' },
      ...Array.from({ length: 41 }, (_, i) => ({ t: 4, from: 'MK', to: 'OP', verb: 'mail', subject: `mail-${i}` })),
      ...Array.from({ length: 40 }, (_, i) => ({ t: 5, from: 'MK', to: 'OP', verb: 'mail', subject: `mail-${i}` })),
    ];
    const ticks = Array.from({ length: 6 }, () => ({ wake: false, measures: { readyToClaimPerH: 9, pickablePerIdle: 0.2 } }));

    // Give the runner a separate checkout view whose only policy change is in its YAML file.
    const repoRoot = join(ctx.universeRoot, 'policy-variant');
    const graphs = join(repoRoot, 'graphs');
    const policies = join(graphs, 'policies');
    mkdirSync(policies, { recursive: true });
    for (const dir of ['loop-agents', 'triggers']) symlinkSync(join(REPO_ROOT, 'graphs', dir), join(graphs, dir));
    symlinkSync(join(REPO_ROOT, 'graphs/policies/brd.yaml'), join(policies, 'brd.yaml'));
    const policy = parse(readFileSync(ELAN_SIM_POLICY_FILE, 'utf8'));
    Object.assign(policy.detectors, {
      pingpong: { ...policy.detectors.pingpong, min_round_trips: 2 },
      silence: { window_ticks: 2 },
      runaway: { max_actions_per_tick: 41 },
      deadlock: { wait_verb: 'blocked', release_verbs: ['release'] },
    });
    writeFileSync(join(policies, 'elan-sim.yaml'), stringify(policy));

    const cases: readonly { name: string; agent: string; expected: readonly AlarmFacts[]; repoRoot?: string }[] = [
      { name: 'empty', agent: 'federation', expected: [] },
      { name: 'shipped-policy', agent: 'brd', expected: [
        [2, 'deadlock', 'LAND-1', ['JUD', 'TRAIN-MANAGER']],
        [3, 'silence', 'kpi:BRD', ['BRD']],
        [4, 'runaway', 'tick:4', ['MK']],
        [6, 'pingpong', 'HAND-04', ['DSP', 'RUN-DOCTOR']],
      ] },
      { name: 'changed-policy', agent: 'brd', repoRoot, expected: [
        [2, 'silence', 'kpi:BRD', ['BRD']],
        [4, 'pingpong', 'HAND-04', ['DSP', 'RUN-DOCTOR']],
      ] },
    ];
    for (const scenario of cases) {
      const file = join(ctx.universeRoot, `${scenario.name}.yaml`);
      const empty = scenario.agent === 'federation';
      writeFileSync(file, stringify({
        schema: 'elan-sim-scene@1',
        id: ctx.scenarioId,
        agent: scenario.agent,
        assumptions: { seed: ctx.seed, clock: '2026-12-11T12:00:00+09:00', llm: 'stub' },
        trace: empty ? [] : trace,
        ticks: empty ? [] : ticks,
        expect: scenario.expected.length
          ? scenario.expected.map(([tick, alarm]) => ({ kind: 'alarm', alarm, tick, count: 1 }))
          : ['pingpong', 'silence', 'runaway', 'deadlock'].map(alarm => ({ kind: 'alarm', alarm, none: true })),
      }));

      const { receipt, errors } = await runElanSimFile(file, scenario.agent, { repoRoot: scenario.repoRoot });
      const alarms = receipt?.alarms.map(a => [a.t, a.alarm, a.subject, a.actors]);
      ctx.recorder.event('federation.detectors', { case: scenario.name, alarms });
      if (receipt?.verdict !== 'pass' || !isDeepStrictEqual(alarms, scenario.expected)) {
        return { ok: false, diff: `${scenario.name}: expected ${JSON.stringify(scenario.expected)}, got ${JSON.stringify(alarms ?? errors)} (${receipt?.reason ?? 'no runner error'})` };
      }
    }
    return { ok: true };
  },
}];
