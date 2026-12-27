import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('remaining repair scene exercises ledger and synthetic pregate at their entrypoints', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-54234-proof-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'LAND-REPAIR-54234-REST-REMAINING-REST-REMAINING', stateRoot: root, runId: 'proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    for (const row of summary.scenarios) if (row.verdict !== 'pass') console.error(JSON.stringify(row));
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(e => e.kind === 'synthetic.pregate')).toMatchObject([{ data: { outcomes: ['draft', 'draft', 'ready'], readyCalls: 1, liveReceipt: false } }]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180000);
