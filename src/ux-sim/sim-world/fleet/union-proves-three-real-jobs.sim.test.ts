import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './union-proves-three-real-jobs.js';
import { createTestRecorder } from '../test-support.js';

type UnionEvent = { readonly seed: number; readonly first: string; readonly second: string };

test('UNION-PROVES-THREE-REAL-JOBS opens from server-backed jobs on two seeds', async () => {
  const outcomes: Array<{ seed: number; ok: boolean; event: UnionEvent | undefined }> = [];
  for (const seed of [1, 2]) {
    const universeRoot = mkdtempSync(join(tmpdir(), `union-three-jobs-s${seed}-`));
    let event: UnionEvent | undefined;
    try {
      const result = await simWorldScenarios[0]!.run({
        world: 'fleet',
        scenarioId: 'UNION-PROVES-THREE-REAL-JOBS',
        seed,
        engine: 'legacy',
        universeRoot,
        recorder: createTestRecorder((_name, data) => {
          if (_name === 'union' && data && typeof data.seed === 'number' && typeof data.first === 'string' && typeof data.second === 'string') {
            event = { seed: data.seed, first: data.first, second: data.second };
          }
        }),
        readProduct: () => '',
        random: () => 0.5,
        device: <T>(id: string): T => {
          throw new Error(`unexpected device lookup: ${id}`);
        },
      });
      outcomes.push({ seed, ok: result.ok, event });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
  expect(outcomes.map(({ seed, ok, event }) => ({ seed, ok, eventSeed: event?.seed }))).toEqual([
    { seed: 1, ok: true, eventSeed: 1 },
    { seed: 2, ok: true, eventSeed: 2 },
  ]);
  for (const { event } of outcomes) {
    expect(event?.first).toContain('facts: failed in 20 min · a hidden check is red');
    expect(event?.second).toContain('facts: passed in 12 min');
    expect(event?.second?.match(/captain: 20/gu)).toHaveLength(2);
  }
}, 15_000);
