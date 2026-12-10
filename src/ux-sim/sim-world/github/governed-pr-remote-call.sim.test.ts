import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOVERNED-PR-REMOTE-CALL verifies cached batched PR queries and per-caller accounting', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'governed-pr-remote-call-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'github',
      seed: 1,
      engine: 'both',
      only: 'GOVERNED-PR-REMOTE-CALL',
      expectBaseFile: null,
      runId: 'governed-pr-remote-call',
      stateRoot,
      isolate: 'inline',
    });
    expect(summary.scenarios.map((row) => row.verdict)).toEqual(['pass', 'pass']);
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('github.remote-call.governed-batch');
    expect(events).toContain('"executed":2');
    expect(events).toContain('"batched":1');
    expect(events).toContain('"cacheHit":1');
    expect(events).toContain('"shared":1');
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
