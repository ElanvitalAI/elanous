import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios as aliases } from './goal-main-types-f0f365a7dafb-proof.js';

test('registered supervisor proof runs the real verdict and retains the PR alias', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62408-'));
  try {
    expect(aliases.map(scene => scene.id)).toContain('GOAL-MAIN-TYPES-2F88F764E63A-PROOF');
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-MAIN-TYPES-2F88F764E63A-PROOF',
      stateRoot: root, runId: 'repair', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    expect(events.find(event => event.kind === 'main-types-port')?.data).toEqual({
      diagnostics: 0, originalScene: 'GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF',
    });
    expect(events.find(event => event.kind === 'land-repair-59282')?.data).toMatchObject({
      repairedLanded: true, landCalls: 1,
    });
    const repair = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-62408-PROOF',
      stateRoot: root, runId: 'contract', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null,
    });
    expect(repair.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
