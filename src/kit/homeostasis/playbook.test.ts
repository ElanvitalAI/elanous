import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercisePrescriptions, foldPrescription } from '../../ux-sim/sim-world/supervisors/guardian-unsupported-prescription-route.js';
import { consumeBrain, registeredRefresh, warningBrain } from '../../ux-sim/sim-world/supervisors/guardian-brain-key-card-false.js';


function run(inputs: readonly Record<string, unknown>[], tickOk = true) {
  const root = mkdtempSync(join(tmpdir(), 'guardian-rx-'));
  try { return exercisePrescriptions(root, inputs, tickOk); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('DSP responsive fold-backlog executes one owner tick and emits no card', () => {
  const result = run([foldPrescription]);
  expect({ ticks: result.ticks, cards: result.cards, receipts: result.receipts.map(({ executed, by }) => ({ executed, by })) })
    .toEqual({ ticks: ['dsp'], cards: [], receipts: [{ executed: true, by: 'owner-self' }] });
});

test('responsive sign routes an otherwise unsupported action to the owner tick', () => {
  const result = run([{ ...foldPrescription, action: 'wake-with-outcome' }]);
  expect(result.ticks).toEqual(['dsp']);
  expect(result.cards).toEqual([]);
  expect(result.receipts[0]).toMatchObject({ executed: true, by: 'owner-self' });
});

test('unmapped actions retain their card while restart-tick uses the existing playbook', () => {
  const result = run([
    { agent: 'dsp', action: 'wake-with-outcome', sign: 'wake' },
    { agent: 'brd', action: 'restart-tick', sign: 'acting' },
  ]);
  expect(result.ticks).toEqual(['brd']);
  expect(result.cards).toHaveLength(1);
  expect(result.cards[0]).toContain('not executed (unsupported)');
  expect(result.receipts.map(({ executed, by }) => ({ executed, by })))
    .toEqual([{ executed: false, by: 'GUARDIAN' }, { executed: true, by: 'GUARDIAN' }]);
});

test('a failed owner tick records the failure for the auditor', () => {
  const result = run([foldPrescription], false);
  expect(result.ticks).toEqual(['dsp']);
  expect(result.cards).toEqual([]);
  expect(result.receipts).toHaveLength(1);
  expect(result.receipts[0]).toMatchObject({ executed: false, by: 'owner-self', trail: ['owner tick failed'] });
  expect(result.failed).toEqual(['-:consume']);
});

test('swap-brain with a clean scan keeps the reason in its receipt and sends zero cards', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-brain-'));
  try {
    const { cards, receipt } = consumeBrain(root, []);
    expect(cards).toHaveLength(0);
    expect(receipt).toMatchObject({ executed: true, trail: ['-:scan=ok', '자격 만료 임박 없음 · 처방 사유 401 Unauthorized', '-:done'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('swap-brain sends one card with the expiring id, KST time, registered command and reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-brain-'));
  try {
    const { cards, receipt } = warningBrain(root);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card).toContain('openai-codex:codex-1');
    expect(card).toContain('2026-12-14 21:00:00 KST');
    expect(card).toContain('처방 사유 401 Unauthorized');
    expect(registeredRefresh(card)).toBe(true);
    expect(receipt.executed).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('one swap-brain card includes manual login guidance for credentials without a refresh door', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-brain-'));
  try {
    const { cards } = consumeBrain(root, [
      { id: 'openai-codex:default', expiresAtMs: Date.parse('2026-12-14T12:00:00Z') },
      { id: 'grok:default', expiresAtMs: Date.parse('2026-12-14T11:00:00Z') },
      { id: 'openai-codex:later', expiresAtMs: Date.parse('2026-12-17T12:00:00Z') },
      { id: 'openai-codex:unknown', expiresAtMs: null },
    ]);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card).toContain('openai-codex:default · 만료 2026-12-14 21:00:00 KST · 재로그인 = 대표 · openai-codex 로그인 문');
    expect(card).toContain('grok:default · 만료 2026-12-14 20:00:00 KST · 재로그인 = 대표 · grok 로그인 문');
    expect(card).not.toContain('eln ');
    expect(card).not.toContain('openai-codex:later');
    expect(card).not.toContain('openai-codex:unknown');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
