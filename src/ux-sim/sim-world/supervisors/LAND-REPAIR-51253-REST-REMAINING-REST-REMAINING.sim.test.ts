import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('remaining scene preserves sealed receipt outcomes', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-51253-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      only: 'LAND-REPAIR-51253-REST-REMAINING-REST-REMAINING',
      stateRoot,
      runId: 'proof',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'land.repair.51253')).toHaveLength(1);
      const data = events.find(event => event.kind === 'land.repair.51253')?.data;
      expect(data.attempts).toEqual(['accepted']);
      expect(data.missing.decision.cls).toBe('no-receipt');
      expect(data.stale.decision.cls).toBe('no-receipt');
      expect(data.failing.decision.cls).toBe('baseline-failing-focused');
      expect(data.conflict.decision.cls).toBe('merge-conflict');
      expect([data.missing.landed, data.stale.landed, data.failing.landed, data.conflict.landed]).toEqual([false, false, false, false]);
      expect(data.accepted.landed).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180000);
