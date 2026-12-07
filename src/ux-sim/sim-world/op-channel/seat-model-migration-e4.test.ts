import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('migration replays the OP model choice after a fresh session boots', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'seat-migration-e4-'));
  try {
    const result = await runSimWorlds({
      worldId: 'op-channel', only: 'OP-SEAT-MODEL-MIGRATION-E4',
      stateRoot, runId: 'migration-e4', seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toMatchObject([
      { scenario: 'OP-SEAT-MODEL-MIGRATION-E4', verdict: 'pass' },
    ]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(event => event.kind.startsWith('seat-model:')).map(event => [event.kind, event.data]))
      .toEqual([
        ['seat-model:command', { command: '/model deep', seat: 'OP' }],
        ['seat-model:migration', { seat: 'OP' }],
        ['seat-model:restored', { seat: 'OP', tier: 'best', choice: 'deep' }],
      ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
