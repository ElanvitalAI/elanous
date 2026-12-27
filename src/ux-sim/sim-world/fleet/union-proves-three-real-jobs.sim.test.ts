import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './union-proves-three-real-jobs.js';
import { createTestRecorder } from '../test-support.js';

type UnionEvent = { readonly seed: number; readonly c1: { readonly open: boolean } };

test('UNION-PROVES-THREE-REAL-JOBS opens from server-backed jobs on two seeds', async () => {
  const outcomes: Array<{ seed: number; ok: boolean; opened: boolean; serverSeed: number | undefined }> = [];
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
          if (data && typeof data.seed === 'number' && typeof data.c1 === 'object' && data.c1 !== null && 'open' in data.c1 && typeof data.c1.open === 'boolean') {
            event = { seed: data.seed, c1: { open: data.c1.open } };
          }
        }),
        readProduct: () => '',
        random: () => 0.5,
        device: <T>(id: string): T => {
          throw new Error(`unexpected device lookup: ${id}`);
        },
      });
      outcomes.push({ seed, ok: result.ok, opened: event?.c1.open === true, serverSeed: event?.seed });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
  expect(outcomes).toEqual([{ seed: 1, ok: true, opened: true, serverSeed: 1 }, { seed: 2, ok: true, opened: true, serverSeed: 2 }]);
}, 15_000);
