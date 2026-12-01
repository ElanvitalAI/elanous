// HAND-DONE-AUTO-REPORT sim scenes under bun test (seeds 1–5 × legacy/graph) ⊕ literal unit checks of the pure parts — the pack
// row in sim-world-supervisors.yaml runs the same module through `eln sim world run supervisors`.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hand-done-report.js';
import { endLine, handCellOf, handDoneFact, handDoneHandoffs, isPregatePass, pregateEnd } from '../../../kit/work-pull/pregate-report.js';

setDefaultTimeout(240_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('the scene list is literal', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-HAND-DONE-REPORT']);
});

for (const scene of simWorldScenarios) {
  test(`${scene.id} · seeds 1–5 × legacy/graph green`, async () => {
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-hand-done-${engine}-`)); dirs.push(universeRoot);
      const ctx = { world: 'supervisors', scenarioId: scene.id, seed, engine, universeRoot, recorder: { event: () => {} },
        random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
  });
}

test('isPregatePass: the two GREEN lane statuses only', () => {
  expect(['GATES_PASS_REVIEW_REQUIRED', 'LIGHT_PASS_NOT_FULL_GATE', 'RED', 'RECEIPT_SYNC_RED', '', undefined].map(isPregatePass)).toEqual([true, true, false, false, false, false]);
});

test('handCellOf: own PR cell → held cell the PR names → the one held cell → none', () => {
  const f = { version: '0.4.1', ownPrCells: [{ pr: 7, cell: 'A' }], held: ['A', 'B'], namedByPr: ['B'] };
  expect(handCellOf(7, f)).toBe('A');
  expect(handCellOf(8, f)).toBe('B');
  expect(handCellOf(8, { ...f, namedByPr: [], held: ['C'] })).toBe('C');
  expect(handCellOf(8, { ...f, namedByPr: [] })).toBeNull();
  expect(handCellOf(8, { ...f, namedByPr: [], held: [] })).toBeNull();
  expect(handCellOf(8, { ...f, namedByPr: [], held: ['C'], prKnown: true })).toBeNull();
});

test('rows and lines are literal', () => {
  const at = Date.parse('2026-12-01T06:40:00.000Z');
  expect(handDoneFact({ seat: 'hand-cc-1', cell: 'X', pr: 41090, head: 'abcdef1234567890', host: 'gate-h', receipt: '/r', status: 'LIGHT_PASS_NOT_FULL_GATE' })).toEqual({
    type: 'hand', state: 'done', seat: 'HAND-CC-1', cell: 'X', ref: 'pr:41090', to: 'abcdef123456', from: 'gate-h', kind: 'pregate', result: 'LIGHT_PASS_NOT_FULL_GATE', source: 'pregate', receipt: '/r' });
  expect(endLine({ seat: 'HAND-CC-1', cell: 'X', pr: 41090, host: 'gate-h', status: 'LIGHT_PASS_NOT_FULL_GATE', receipt: '/r' }))
    .toBe('[손 완료] HAND-CC-1 · X · PR #41090 · pregate PASS(gate-h) · 영수 /r · 다음: 착지 대기');
  expect(endLine({ seat: 'HAND-CC-1', cell: 'X', pr: 41090, host: 'gate-h', status: 'RECEIPT_SYNC_RED', receipt: '', fail: 'receipt-fetch-TimeoutExpired' }))
    .toBe('[손 pregate RED] HAND-CC-1 · X · PR #41090 · pregate RED(gate-h) · 실패 receipt-fetch-TimeoutExpired · 영수 - · 다음: 고쳐서 push → pregate --light');
});

test('handDoneHandoffs: only pregate hand/done rows with a seat, cell and time', () => {
  expect(handDoneHandoffs([
    { ts: '2026-12-01T06:40:00.000Z', type: 'hand', state: 'done', seat: 'hand-cc-1', cell: 'X', ref: 'pr:41090', source: 'pregate' },
    { ts: '2026-12-01T06:41:00.000Z', type: 'hand', state: 'done', seat: 'HAND-2', cell: 'Y', ref: 'pr:1', source: 'other' },
    { ts: 'bad', type: 'hand', state: 'done', seat: 'HAND-3', cell: 'Z', source: 'pregate' },
    { ts: '2026-12-01T06:42:00.000Z', type: 'hand', state: 'idle', seat: 'HAND-4', cell: 'W', source: 'pregate' },
  ])).toEqual([{ seat: 'HAND-CC-1', atMs: Date.parse('2026-12-01T06:40:00.000Z'), why: 'ready', ref: '#41090', cells: ['X'] }]);
});

test('pregateEnd fails open: throwing ports never throw · no seat / no PR → nothing', async () => {
  const boom = () => { throw new Error('x'); };
  const ports = { cellFacts: () => ({ version: 'v', ownPrCells: [{ pr: 5, cell: 'C' }], held: ['C'], namedByPr: [] }), post: boom, wake: boom, fact: boom, evidence: boom };
  const r = await pregateEnd({ seat: 'HAND-1', pr: 5, head: 'abcdef123456', host: 'h', status: 'LIGHT_PASS_NOT_FULL_GATE', receipt: '/r' }, ports);
  expect([r.acted, r.cell, r.pass, r.mailId]).toEqual([true, 'C', true, undefined]);
  expect((await pregateEnd({ seat: '', pr: 5, head: 'a', host: 'h', status: 'RED' }, ports)).acted).toBe(false);
  expect((await pregateEnd({ seat: 'HAND-1', pr: 0, head: 'a', host: 'h', status: 'RED' }, ports)).acted).toBe(false);
  expect((await pregateEnd({ seat: 'HAND-1', pr: 5, head: 'a', host: 'h', status: 'RED' }, { ...ports, cellFacts: boom })).acted).toBe(false);
});
