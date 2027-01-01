import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-66369-proof.js';

const id = 'GOAL-LAND-REPAIR-66369-PROOF';

test('land repair 66369 proof is registered and runs the shipped app detail path', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'land-repair-66369-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'land-repair-66369-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string; data?: unknown });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'proposal.refused', data: { status: 'autopsy', reason: 'state expected OPEN, observed CLOSED', ownerComments: 0 } }));
      expect(events.some(event => event.kind === 'sealed-undo-records')).toBe(false);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #66369 — focused proof-run timeout.
