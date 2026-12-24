import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('card evidence repair proof runs real test and simulated pinned retry and open PR harvest', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-c036-proof-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-MAIN-C0362E9CB9C2AFF371B6-PROOF', stateRoot, runId: 'proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    for (const row of summary.scenarios) if (row.verdict !== 'pass') console.error(JSON.stringify(row));
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(e => e.kind === 'recovery.test')).toMatchObject([{ data: { file: 'src/task-agent/card-evidence.test.ts', pass: 59, fail: 0 } }]);
      expect(events.filter(e => e.kind === 'recovery.retry')).toMatchObject([{ data: { launches: 2, files: [['src/task-agent/card-evidence.test.ts'], ['src/task-agent/card-evidence.test.ts']] } }]);
      expect(events.filter(e => e.kind === 'recovery.harvest')).toMatchObject([{ data: { status: 'done', pr: 49232, pregate: 'queued' } }]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 180000);
