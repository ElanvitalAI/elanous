// BLOCK-ANSWER-RUNNER-STATUS sim scene under bun test (seeds 1–5 · both engines) — the pack row in sim-world-supervisors.yaml runs
// the same module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './block-runner-status.js';
import { runnerStatus, blockRefIds, boardCanonLine } from '../../../kit/mail-route/runner-status.js';
import { parseBlockAnswerPolicy, decideBlockAnswer } from '../../../kit/mail-route/block-answer.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

for (const engine of ['legacy', 'graph'] as const) {
  test(`SUP-BLOCK-RUNNER-STATUS · seeds 1–5 green · ${engine}`, async () => {
    const events: Array<{ kind: string; data: unknown }> = [];
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-block-runner-status-')); dirs.push(universeRoot);
    const ctx = {
      world: 'supervisors', scenarioId: 'SUP-BLOCK-RUNNER-STATUS', seed: 1, engine, universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-BLOCK-RUNNER-STATUS']);
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const data = events.find((e) => e.kind === 'block-runner-status')?.data as { engine: string; rows: Array<{ seed: number; runner: { answered: number; mails: number; human: number }; climb: { cards: number }; fold: { requeue: number } }> };
    expect(data.engine).toBe(engine);
    expect(data.rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
    for (const r of data.rows) expect([r.runner.answered, r.runner.mails, r.runner.human, r.climb.cards, r.fold.requeue]).toEqual([20, 20, 0, 1, 1]);
  });
}

test('runner lookup: live writer · open PR in hold · stale facts · none', () => {
  const now = Date.parse('2026-11-30T00:30:00.000Z');
  const o = { leaseMin: 45, prHoldMin: 240 };
  const none = runnerStatus({ prs: [], landed: [], receipts: [], runs: [] }, now, o);
  expect(none.state).toBe('none');
  expect(none.line.startsWith('기존 수행선 없음 — 새로 실행 허용(재발사 아님)')).toBe(true);
  const live = runnerStatus({ prs: [{ number: 7, branch: 'b/x', updatedAt: '2026-11-30T00:00:00.000Z' }], landed: [], receipts: [], runs: [] }, now, o);
  expect([live.state, live.line]).toEqual(['live', '살아 있는 수행선: PR #7(b/x · 갱신 30분 전)']);
  const stale = runnerStatus({ prs: [], landed: [], receipts: [], runs: [{ runId: 'r1', lastAt: '2026-11-29T20:30:00.000Z', terminal: null, path: '/l/r1.jsonl' }], writer: { seat: 'TC', at: '2026-11-29T22:00:00.000Z' } }, now, o);
  expect([stale.state, stale.line]).toEqual(['stale', '살아 있는 수행선 없음 — 새로 실행 허용(재발사 아님) · 마지막 기록: 런 r1(중단 · 4시간 전 · /l/r1.jsonl) · writer TC(3시간 전 · lease 45분 지남)']);
});

test('block refs and board line are structured', () => {
  expect(blockRefIds(['pr:40898', 'run:run-1', 'cell:X', 'pr:abc', 'pr:40898'])).toEqual({ prs: [40898], runs: ['run-1'] });
  expect(boardCanonLine({ active: '0.4.2', blockVersion: '0.4.1', cellId: 'C', cell: { status: 'yellow', owner: 'OP', writer: { seat: 'HAND-21', at: 'x' } } }))
    .toBe('정본 판 = HQ 0.4.1(진행 판 0.4.2) · C = yellow · owner OP · writer HAND-21');
});

test('open patterns answer any recipient · the rest stays the recipient\'s', () => {
  const problems: string[] = [];
  const p = parseBlockAnswerPolicy({ answerFor: ['OP'], openPatterns: ['E'], answerBy: { E: 'run-doctor' }, lookups: { runner: 'runner-status' },
    rules: [{ pattern: 'E', when: { about: 'runner' }, action: 'proceed' }, { pattern: 'B', when: { kind: 'receipt' }, action: 'proceed' }],
    answers: { 'E-proceed': 'look', 'B-proceed': 'run once' } }, problems);
  expect(problems).toEqual([]);
  expect(p.lookups).toEqual({ runner: 'runner-status' });
  const facts = { kind: 'receipt', about: 'runner', otherWip: false, ownPr: false, otherWriter: 'none' as const, cellPr: false, runner: 'none' as const, detail: 'L' };
  const b = { version: '1', cell: 'C', by: 'H', on: 'TC', at: '2026-11-30T00:00:00.000Z' };
  expect(decideBlockAnswer(b, facts, p)).toEqual({ verdict: 'answer', pattern: 'E', action: 'proceed', text: 'look · 조회: L', rule: 0, voice: 'RUN-DOCTOR' });
  expect(decideBlockAnswer(b, { ...facts, about: '' }, p)).toEqual({ verdict: 'wait', why: 'not-for-steward' });
  expect(decideBlockAnswer({ ...b, on: 'OP' }, { ...facts, about: '' }, p)).toMatchObject({ verdict: 'answer', pattern: 'B' });
});
