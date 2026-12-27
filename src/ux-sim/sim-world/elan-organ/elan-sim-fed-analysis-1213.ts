// ELAN-SIM-FED-ANALYSIS-1213 — patrol reports unsupported scenes without claiming they ran.
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sweepScenes } from '../../elan-sim/sweep/sweep.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-FED-ANALYSIS-1213',
  title: 'Federation scene patrol names simulation blind spots',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const root = ctx.universeRoot;
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    writeFileSync(join(root, 'graphs/policies/elan-sim.yaml'), readFileSync(join(repo, 'graphs/policies/elan-sim.yaml')));
    const original = readFileSync(join(repo, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml'), 'utf8');
    for (const [agent, files] of [['brd', ['a', 'b']], ['tc', ['c']]] as const) {
      const dir = join(root, 'src/ux-sim/elan-sim/scenes', agent);
      mkdirSync(dir, { recursive: true });
      for (const file of files) writeFileSync(join(dir, `${file}.yaml`), original.replace('agent: brd', `agent: ${agent}`).replace('llm: stub', 'llm: replay'));
    }
    const result = await sweepScenes(loadSweepPolicy(), root);
    const findings = result.findings.map(f => [f.elan, f.shape, f.severity, f.source]);
    const trigger = readGraphFile(join(repo, 'graphs/triggers/elan-sim-fed-sweep.yaml'));
    ctx.recorder.event('patrol', { seen: result.seen, findings, cron: trigger.loop.trigger.cron });
    if (result.status !== 'ok' || result.seen.unsupported !== 3 || result.seen.fail !== 0 || result.seen.error !== 0
      || JSON.stringify(findings) !== JSON.stringify([['BRD', 'scene-sim-blind', 'low', 'scene'], ['TC', 'scene-sim-blind', 'low', 'scene']])
      || trigger.loop.trigger.cron !== '23 * * * *' || trigger.entry_node !== 'scenes') {
      return simWorldFailure(JSON.stringify({ result, cron: trigger.loop.trigger.cron }), 'Expected one low blind finding per unsupported Elan on the hourly scene patrol');
    }
    return { ok: true };
  },
}];
