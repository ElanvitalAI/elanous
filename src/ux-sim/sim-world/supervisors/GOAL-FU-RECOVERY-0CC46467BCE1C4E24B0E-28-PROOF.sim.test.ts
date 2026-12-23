import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('C1 stale-main recovery proof runs the real regression on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-recovery-c1-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-RECOVERY-0CC46467BCE1C4E24B0E-28-PROOF', stateRoot, runId: 'proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(e => e.kind === 'moved-green-t1')).toMatchObject([{ data: { active: [], submits: 0 } }]);
      expect(events.filter(e => e.kind === 'healed-t5')).toMatchObject([{ data: { epStatus: 'closed' } }]);
      expect(events.some(e => e.kind === 'same-head-stale-t6' && e.data.active.includes('Main status stale:main'))).toBeTrue();
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
