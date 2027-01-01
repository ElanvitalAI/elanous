import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-7BCC9F1D72BA4CE24B12558B-PROOF',
  title: 'Ladder proof registered in both engines',
  async run(ctx) {
    const unrelated = join(ctx.universeRoot, 'unrelated-pr-change.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    const result = await runSimWorlds({ worldId: 'fleet', seed: ctx.seed, engine: 'both',
      only: 'GOAL-CAPSULE-ISOLATION-LADDER-PROOF', stateRoot: join(ctx.universeRoot, 'fleet'),
      runId: 'ladder-registration', expectBaseFile: null, isolate: 'inline' });
    const records = result.scenarios.map(({ scenario, engine, verdict }) => ({ scenario, engine, verdict }))
      .sort((a, b) => a.engine.localeCompare(b.engine));
    ctx.recorder.event('ladder-registration', { records, ok: result.ok });
    if (!result.ok || JSON.stringify(records) !== JSON.stringify([
      { scenario: 'GOAL-CAPSULE-ISOLATION-LADDER-PROOF', engine: 'graph', verdict: 'pass' },
      { scenario: 'GOAL-CAPSULE-ISOLATION-LADDER-PROOF', engine: 'legacy', verdict: 'pass' },
    ])) return simWorldFailure(JSON.stringify(records), 'Ladder proof must pass in both engines');
    if (readFileSync(unrelated, 'utf8') !== 'unrelated pull request change\n') {
      return simWorldFailure('Unrelated change was modified', 'Unrelated change must remain intact');
    }
    return { ok: true };
  },
}];
