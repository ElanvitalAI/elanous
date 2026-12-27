import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('DOCTOR-LIGHT-ENTRY proof runs on both engines with real CLI import traces', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'doctor-light-entry-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop',
      only: 'GOAL-DOCTOR-LIGHT-ENTRY-PROOF',
      stateRoot,
      runId: 'doctor-light-entry-proof',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine ?? ''])).toEqual([
      ['legacy', 'pass', ''],
      ['graph', 'pass', ''],
    ]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const importEvents = events.filter(event => event.kind === 'doctor.imports');
      expect(importEvents.length).toBe(5);
      expect(importEvents.every(event => Array.isArray(event.data.forbidden) && event.data.forbidden.length === 0)).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
