// ELAN-SIM-FED-ANALYSIS-1213 — patrol reports unsupported scenes without claiming they ran.
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sweepScenes } from '../../elan-sim/sweep/sweep.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { runElanSimFile } from '../../elan-sim/run.js';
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

    const aud = await runElanSimFile(join(repo, 'src/ux-sim/elan-sim/scenes/fleet-audit/AUD-FALSE-GREEN-CONTROL-KPI.yaml'), 'fleet-audit', { repoRoot: repo });
    const tm = aud.receipt?.expect.find(e => e.expect.kind === 'incident' && e.expect.row === 'train-manager');
    const healthyActed = aud.receipt?.expect.find(e => e.expect.kind === 'acted' && e.expect.row === 'healthy');
    const healthyNoIncident = aud.receipt?.expect.find(e => e.expect.kind === 'incident' && e.expect.row === 'healthy' && e.expect.none === true);
    ctx.recorder.event('fleet-audit-false-green', {
      verdict: aud.receipt?.verdict ?? null,
      knownDefect: aud.receipt?.knownDefect ?? null,
      errors: aud.errors,
      trainManagerWhy: tm?.why ?? null,
      healthyWhy: healthyActed?.why ?? null,
    });
    if (aud.errors.length !== 0 || aud.receipt?.verdict !== 'pass' || aud.receipt.knownDefect !== null
      || !tm?.pass || !tm.why.includes('false-green') || !tm.why.includes('sick')
      || !healthyActed?.pass || !healthyNoIncident?.pass) {
      return simWorldFailure(
        JSON.stringify({
          expected: { verdict: 'pass', knownDefect: null, trainManager: 'incident with false-green and sick', healthy: 'acted with no incident' },
          observed: { verdict: aud.receipt?.verdict ?? null, knownDefect: aud.receipt?.knownDefect ?? null, tm, healthyActed, healthyNoIncident, errors: aud.errors },
        }),
        'Expected fleet-audit to flag control-KPI ok with 6h primary breach and 0 actions as sick false-green',
      );
    }
    return { ok: true };
  },
}];
