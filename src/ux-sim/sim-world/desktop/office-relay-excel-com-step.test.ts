import { createSimWorldRecorder } from '../recorder.js';
import { productReader } from '../product-files.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runExcelComStep } from '../../../office/excel-com-step.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { exerciseExcelUnit } from './office-relay-excel-com-step.js';

const root = resolve(import.meta.dir, '../../../..');
test('desktop pack: table/write/hash and both L2 edges GREEN on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'excel-pack-'));
  try {
    for (const suffix of ['PROOF', 'MISSING-APP', 'LOCKED']) {
    const result = await runSimWorldPackInProcess({ world: 'desktop',
      packRoot: join(root, 'src/ux-sim/worlds'), only: `GOAL-OFFICE-RELAY-EXCEL-COM-STEP-${suffix}`,
      engine: 'both', seed: 1, runDir,
      expectFile: join(root, 'src/ux-sim/worlds/expect/desktop/office-relay-excel-com-step.json'), expectBaseFile: null });
    expect(result.rows).toHaveLength(2);
    expect(result.rows.map(row => row.actual)).toEqual(Array(2).fill('pass'));
    }
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

test('same scenes turn RED when write or error routing is switched off', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'excel-mutation-'));
  const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'desktop', scenario: 'fixture', engine: 'legacy', seed: 1 });
  const ctx: SimWorldScenarioContext = { world: 'desktop', scenarioId: 'mutation', engine: 'legacy', seed: 1,
    universeRoot, random: () => 0, device: () => { throw new Error('Unused'); },
    recorder, readProduct: productReader(root, recorder, new Set()) };
  try {
    expect((await exerciseExcelUnit(ctx, 'proof', (step, port) => runExcelComStep({ ...step, writes: [] }, port))).ok).toBe(false);
    for (const edge of ['missing-app', 'locked'] as const) {
      expect((await exerciseExcelUnit(ctx, edge, async (step, port) => {
        const result = await runExcelComStep(step, port);
        return result.status === 'completed' ? result : { ...result, status: 'failed', route: 'card' };
      })).ok).toBe(false);
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('COM read failure releases owned session, omits raw error, and never saves', async () => {
  const calls: string[] = [];
  const result = await runExcelComStep({ targetHandle: 'fixture', workbookHandle: 'fixture', sheet: 'Sheet1', range: 'A1', writes: [] }, {
    async open() { return {
      async write() { throw new Error('Unused'); },
      async read() { throw new Error('sensitive diagnostic'); },
      async saveCloseAndHash() { calls.push('save'); return ''; },
      async release() { calls.push('release'); },
    }; },
  });
  expect(result).toEqual({ schema: 'office-relay-excel@1', status: 'failed', route: 'card' });
  expect(calls).toEqual(['release']);
});

test('invalid hash cannot hand off; release failure requires human review', async () => {
  for (const cleanupFails of [false, true]) {
    const row = await runExcelComStep({ targetHandle: 'fixture', workbookHandle: 'fixture', sheet: 'Sheet1', range: 'A1', writes: [] }, {
      async open() { return {
        async write() {}, async read() { return [[1]]; },
        async saveCloseAndHash() { return 'invalid'; },
        async release() { if (cleanupFails) throw new Error('sensitive diagnostic'); },
      }; },
    });
    expect(row).toEqual({ schema: 'office-relay-excel@1', status: cleanupFails ? 'needs-human' : 'failed', route: 'card' });
  }
});
