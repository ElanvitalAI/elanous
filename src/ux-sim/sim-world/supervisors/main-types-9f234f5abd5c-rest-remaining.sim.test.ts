import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('remaining type proof runs both merged checks through the supervisor pack', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'remaining-types-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'MAIN-TYPES-9F234F5ABD5C-REST-REMAINING',
      stateRoot, runId: 'merged', engine: 'legacy', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({ kind: 'main-types.remaining', data: { originalProof: 'passed', syntheticConfig: 'refused' } }));
    expect(events).toContainEqual(expect.objectContaining({ kind: 'main-types.remaining-verified', data: { files: 3, syntheticProbe: true, strict: true } })); // 출처: #60110 — main's three target files
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
