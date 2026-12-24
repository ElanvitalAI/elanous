import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('remaining scene preserves the earlier proof and exercises synthetic pregate outcomes', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-54234-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'LAND-REPAIR-54234-REST-REMAINING', stateRoot, runId: 'proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    for (const row of summary.scenarios) if (row.verdict !== 'pass') console.error(JSON.stringify(row));
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(e => e.kind === 'recovery.test')).toMatchObject([{ data: { file: 'src/task-agent/card-evidence.test.ts', pass: 59, fail: 0 } }]);
      expect(events.filter(e => e.kind === 'recovery.harvest')).toMatchObject([{ data: { status: 'done', pr: 49232, pregate: 'queued' } }]);
      expect(events.filter(e => e.kind === 'synthetic.pregate')).toMatchObject([{ data: { outcomes: ['draft', 'draft', 'ready'], readyCalls: 1 } }]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 180000);
