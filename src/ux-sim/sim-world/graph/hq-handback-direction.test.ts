import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('HQ-HANDBACK-DIRECTION-BUG proves both guards through the registered scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'hq-handback-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'graph',
      seed: 1,
      engine: 'graph',
      only: 'HQ-HANDBACK-DIRECTION-BUG',
      stateRoot,
      runId: 'handback-direction',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result).toMatchObject({ ok: true });
    expect(result.scenarios).toMatchObject([{ scenario: 'HQ-HANDBACK-DIRECTION-BUG', verdict: 'pass' }]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(event => event.kind === 'hq.move.guard')).toMatchObject([
      { data: { direction: 'handback', dryRun: false, nodeId: 'a0-preflight', status: 'failed', pass: true } },
      { data: { direction: 'promote', dryRun: true, nodeId: 'a0-preflight', status: 'failed', pass: true } },
    ]);
    expect(events.filter(event => event.kind === 'done-when')).toMatchObject([
      { data: { cell: 'HQ-HANDBACK-DIRECTION-BUG', synthetic: true, pass: true, handback: true, offlineDryRun: true } },
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
