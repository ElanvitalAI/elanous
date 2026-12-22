import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { ElanSimReceipt } from '../../elan-sim/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-SCENE-TRIGGER-STARVATION',
  title: 'Persistent KPI violation without BRD ticks emits one silence alarm',
  async run(ctx) {
    for (const [name, value, breached] of [['violation', 9, true], ['control', 60, false]] as const) {
      const root = join(ctx.universeRoot, name);
      mkdirSync(root, { recursive: true });
      const file = join(root, 'scene.yaml');
      writeFileSync(file, `schema: elan-sim-scene@1\nid: STARVATION-${name.toUpperCase()}\nagent: brd\nstart: "2026-12-11T00:00:00Z"\ntick_min: 60\noverlay: { merge: { card: { control_kpi: ready_to_claim_per_hour } } }\nticks:\n  - { wake: false, measures: { readyToClaimPerH: ${value} } }\n  - { wake: false, measures: { readyToClaimPerH: ${value} } }\n  - { wake: false, measures: { readyToClaimPerH: ${value} } }\n  - { wake: false, measures: { readyToClaimPerH: ${value} } }\nexpect:\n  - { kind: alarm, alarm: silence, ${breached ? 'count: 1' : 'none: true'} }\n`);
      const result = await simCli(['sim', 'elan', 'brd', '--scene', file, '--json'], {
        mode: 'spawn', allowPaths: [['sim', 'elan']], stateRoot: root,
        env: { TMPDIR: root }, timeoutMs: 60_000,
      });
      let receipt: ElanSimReceipt | undefined;
      try { [receipt] = JSON.parse(result.stdout) as ElanSimReceipt[]; } catch { /* reported below */ }
      if (result.exitCode !== 0 || !receipt || receipt.verdict !== 'pass') {
        return { ok: false, diff: `${name}: CLI failed: ${result.stdout} ${result.stderr}` };
      }
      const observed = {
        ticks: receipt.ticks.map(t => [t.tick, t.woke, t.kpi.value, t.kpi.ok, t.actions.length, t.events.filter(e => e.kind === 'acted' || e.kind === 'mail' || e.kind === 'card').length, t.resources.brainCalls]),
        alarms: receipt.alarms.filter(a => a.alarm === 'silence').map(a => [a.t, a.alarm, a.actors]),
      };
      ctx.recorder.event('starvation.observed', { name, ...observed });
      const expected = {
        ticks: breached
          ? [[1, false, 9, false, 0, 0, 0], [2, false, 9, false, 0, 0, 0], [3, false, 9, false, 0, 0, 0], [4, false, 9, false, 0, 0, 0]]
          : [[1, false, 60, true, 0, 0, 0], [2, false, 60, true, 0, 0, 0], [3, false, 60, true, 0, 0, 0], [4, false, 60, true, 0, 0, 0]],
        alarms: breached ? [[3, 'silence', ['BRD']]] : [],
      };
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        return { ok: false, diff: `${name}: expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
      }
    }
    return { ok: true };
  },
}];
