import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorlds } from '../kernel.js';

test('NEXUS startup preserves member relay configuration across restart', async () => {
  const tempBase = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const stateRoot = mkdtempSync(join(tempBase, 'nexus-config-'));
  const cell = 'NEXUS-RUN-CONFIG-CLOBBER';
  try {
    const summary = await runSimWorlds({
      worldId: 'nexus', only: cell, stateRoot, runId: 'nexus-config',
      seed: 1, engine: 'legacy', expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(event => event.kind === 'done-when')).toMatchObject([
      { data: { cell, pass: true, synthetic: true } },
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
