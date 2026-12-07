import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { scopeSceneId } from './finance-defaults-scope.js';

test('the registered finance scope scene records all keys and the budget decision', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'finance-scope-'));
  try {
    const result = await runSimWorlds({
      worldId: 'config',
      runId: 'finance-scope',
      only: scopeSceneId,
      engine: 'both',
      seed: 1,
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8');
      expect(events.match(/"kind":"finance-scope.key"/g)).toHaveLength(12);
      expect(events).toContain('"minimumFiles":12');
      expect(events).toContain('"candidateList":"unavailable"');
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
