import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { contractAmendScene, simWorldScenarios } from './checklist-contract-amend.js';

test('ops/CHECKLIST-CONTRACT-AMEND passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/ops/checklist-contract-amend.yaml'), 'utf8')).toContain('id: CHECKLIST-CONTRACT-AMEND');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/ops/checklist-contract-amend.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['ops/CHECKLIST-CONTRACT-AMEND']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-contract-amend-'));
  try {
    const ctx = {
      world: 'ops', scenarioId: 'CHECKLIST-CONTRACT-AMEND', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-contract-amend-dbg-'));
      try { console.error(JSON.stringify((await contractAmendScene(join(dir, 'config'))).observed, null, 1).slice(0, 4000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('ops/CHECKLIST-CONTRACT-AMEND verifies complete persisted signed revisions through rev 3', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-contract-amend-rev3-'));
  try {
    const { observed, expected } = await contractAmendScene(join(dir, 'config'));
    const expectedRevisions = [
      {
        from: 1,
        to: 2,
        by: 'OP',
        reason: '계약 개정 rev 2 · core +C2 · edges +E2 · 서명 무효 → yellow · by OP · 사유: review: the contract proves one direction only',
      },
      {
        from: 2,
        to: 3,
        by: 'OP',
        reason: '계약 개정 rev 3 · core \u2212C2 · edges \u2212E2 · by OP · 사유: back to one direction',
      },
    ];
    expect(observed.signed.revisions).toHaveLength(2);
    expect(observed.signed.revisions).toEqual(expectedRevisions);
    expect(expected.signed.revisions).toEqual(expectedRevisions);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
