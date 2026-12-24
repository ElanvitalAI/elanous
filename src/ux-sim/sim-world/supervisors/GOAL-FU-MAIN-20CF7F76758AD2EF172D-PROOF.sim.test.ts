import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('recovery proof exercises seat-tab, pinned retry and open PR harvest on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-20cf-proof-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-MAIN-20CF7F76758AD2EF172D-PROOF', stateRoot, runId: 'proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(e => e.kind === 'recovery.stall')).toMatchObject([{ data: { working: ['seat-tab', 'working', false], stalled: ['stalled', true], signals: [1, 0, 0, 1] } }]);
      expect(events.filter(e => e.kind === 'recovery.retry')).toMatchObject([{ data: { launches: 2, files: [['src/worker/profile.test.ts'], ['src/worker/profile.test.ts']] } }]);
      expect(events.filter(e => e.kind === 'recovery.harvest')).toMatchObject([{ data: { status: 'done', pr: 49232, pregate: 'queued' } }]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);
