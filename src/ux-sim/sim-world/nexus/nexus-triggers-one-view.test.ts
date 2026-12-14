import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('NEXUS-TRIGGERS-ONE-VIEW: synthetic triggers from 4 sources show as one list (3 seeds)', async () => {
  const cell = 'NEXUS-TRIGGERS-ONE-VIEW';
  const stateRoot = mkdtempSync(join(process.cwd(), '.nexus-triggers-scene-'));
  try {
    for (const [seed, expectedUsers] of [[1, 4], [2, 5], [3, 3]] as const) {
      const summary = await runSimWorlds({
        worldId: 'nexus', only: cell, stateRoot, runId: `nexus-triggers-${seed}`,
        seed, engine: 'legacy', expectBaseFile: null, isolate: 'inline',
      });
      expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
      const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
        .trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'done-when')).toMatchObject([{ data: { cell, pass: true, synthetic: true } }]);
      expect(events.find(event => event.kind === 'nexus-triggers')?.data).toMatchObject({ sources: 4, user: expectedUsers, system: 1 });
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
