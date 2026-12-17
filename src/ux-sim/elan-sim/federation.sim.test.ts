import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFederation } from './federation.js';

test('Without a hand, a BRD pull cannot produce a train entry or replace an expired landing', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fed-no-hand-'));
  try {
    const rows = await runFederation({
      universeRoot, start: '2026-12-12T00:00:00Z', ticks: 3, tickMin: 5,
      hands: [], next: [{ id: 'FED-A', title: 'Ready', status: 'yellow', priority: 'P1', paths: [] }],
      priorLandings: [Date.parse('2026-12-11T23:05:00Z')],
    });
    expect(rows.map(r => r.moves)).toEqual([['FED-A'], [], []]);
    expect(rows.flatMap(r => r.assignments)).toEqual([]);
    expect(rows.flatMap(r => r.train)).toEqual([]);
    expect(rows.map(r => r.landsPerHour)).toEqual([1, 0, 0]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
