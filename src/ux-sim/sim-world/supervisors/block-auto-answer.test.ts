// BLOCK-AUTO-ANSWER sim scene under bun test (seeds 1–5 inside one run) — the pack row in sim-world-supervisors.yaml runs the
// same module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './block-auto-answer.js';
import { decideBlockAnswer, parseBlockAnswerPolicy, blockAnswerKpi } from '../../../kit/mail-route/block-answer.js';
import { cardAddresses, doorSenders } from '../../../kit/mail-route/system-senders.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('SUP-BLOCK-AUTO-ANSWER · seeds 1–5 green', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-block-auto-answer-')); dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors', scenarioId: 'SUP-BLOCK-AUTO-ANSWER', seed: 1, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-BLOCK-AUTO-ANSWER']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = (events.find((e) => e.kind === 'block-auto-answer')?.data as { rows: Array<{ seed: number; flood: { turns: number } }> }).rows;
  expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
  for (const r of rows) expect(r.flood.turns).toBeLessThanOrEqual(20); // 출처: #40879 — steward-mail.yaml kpi.wakesPerHourMax (OP 깨움 ≤ 20/h)
});

test('blockAnswer policy: a bad rule is skipped with a problem · first match wins', () => {
  const problems: string[] = [];
  const p = parseBlockAnswerPolicy({ answerFor: ['op'], crownTopics: ['money'], escalateKinds: ['hold'],
    rules: [{ pattern: 'Z', when: { kind: 'x' }, action: 'proceed' }, { pattern: 'B', when: { kind: 'receipt' }, action: 'proceed' }, { pattern: 'A', when: { kind: 'receipt' }, action: 'release' }],
    answers: { 'B-proceed': 'run once', 'A-release': 'pool' } }, problems);
  expect(problems.length).toBe(1);
  const facts = { kind: 'receipt', about: '', otherWip: false, ownPr: false, otherWriter: 'none' as const, cellPr: false };
  const b = { version: '1', cell: 'C', by: 'H', on: 'OP', at: '2026-11-29T00:00:00.000Z' };
  expect(decideBlockAnswer(b, facts, p)).toEqual({ verdict: 'answer', pattern: 'B', action: 'proceed', text: 'run once', rule: 0 });
  expect(decideBlockAnswer({ ...b, on: 'TC' }, facts, p)).toEqual({ verdict: 'wait', why: 'not-for-steward' });
  expect(decideBlockAnswer(b, { ...facts, about: 'money' }, p)).toEqual({ verdict: 'crown', why: 'about:money' });
  expect(decideBlockAnswer(b, { ...facts, kind: 'hold' }, p)).toEqual({ verdict: 'crown', why: 'kind:hold' });
  expect(decideBlockAnswer(b, { ...facts, kind: 'question' }, p)).toEqual({ verdict: 'wait', why: 'no-rule' });
});

test('system senders are read from declarations (no names in code)', () => {
  expect(cardAddresses({ identity: { address: 'judge-butler', voices: ['X-VOICE'] }, loop: { voice: 'LAND-GRAPH' } })).toEqual(['JUDGE-BUTLER', 'X-VOICE', 'LAND-GRAPH']);
  // AUD-SUP-REPRESENTATIVE: a demoted graph body's machine voice ⊕ its old address (SUPERVISOR-AUDITOR → COS 11/11 unanswered)
  expect(cardAddresses({ body: { address: 'aud', aliases: ['SUPERVISOR-AUDITOR', 'not an address!'] } })).toEqual(['AUD', 'SUPERVISOR-AUDITOR']);
  expect(doorSenders({ block: { clock: { sender: 'BLOCK-CLOCK' } }, list: [{ sender: 'FED-SNAPSHOT' }], sender: 'not an address!' })).toEqual(['BLOCK-CLOCK', 'FED-SNAPSHOT']);
});

test('block answer KPI: auto share over the window', () => {
  const now = Date.parse('2026-11-29T12:00:00.000Z');
  const k = blockAnswerKpi([
    { at: '2026-11-29T11:00:00.000Z', auto: true, pattern: 'A' }, { at: '2026-11-29T11:30:00.000Z', auto: true, pattern: 'B' },
    { at: '2026-11-29T11:40:00.000Z', auto: false, pattern: 'manual' }, { at: '2026-11-27T11:40:00.000Z', auto: true, pattern: 'A' },
  ], now, 24);
  expect(k.answered).toBe(3);
  expect(k.auto).toBe(2);
  expect(k.autoShare).toBe(66.7);
  expect(k.line).toBe('block answers 24h 3 · auto 2 (66.7%) · A 1 · B 1 · manual 1');
});
