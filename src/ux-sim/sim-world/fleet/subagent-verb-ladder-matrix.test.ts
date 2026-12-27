import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matrixRows, promotionBlocked, promotionProof, runMatrixRow } from './subagent-verb-ladder-matrix.js';
import { simWorldScenarios } from '../supervisors/REBUILD-PR-49913-PROOF.js';
import type { SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

for (const row of matrixRows) test(`verb matrix ${row.id}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-matrix-'));
  try {
    const result: SimWorldScenarioOutcome & { readonly reason?: string } = await runMatrixRow({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext, row);
    if (!row.red && !result.ok) throw new Error(JSON.stringify(result));
    expect(result.ok).toBe(!row.red);
    if (row.red) expect(result.reason).toBe('verb isolation mismatch');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('promotion receipts fail closed and reject looping receipts', async () => {
  expect(await promotionProof()).toMatchObject({ ok: false, reason: promotionBlocked });
  expect(await promotionProof({ attempt: async () => ({ promotions: 2, stopped: false }) })).toMatchObject({ ok: false, reason: 'promotion loop not stopped' });
  let levels: readonly string[] = [];
  expect(await promotionProof({ attempt: async input => { levels = input; return { promotions: 1, stopped: true }; } })).toEqual({ ok: true });
  expect(levels).toEqual(['L2b', 'L3', 'L2b']);
});

test('red matrix rows retain their refusal reason through the real batch path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-matrix-red-'));
  try {
    const row = matrixRows.find(candidate => candidate.red);
    expect(row).toBeDefined();
    const result = await runMatrixRow({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext, row!);
    expect(result).toMatchObject({ ok: false, reason: 'verb isolation mismatch' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('supervisor proof keeps the red-row refusal reason on the scenario path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-matrix-supervisor-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
