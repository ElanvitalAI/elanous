import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrReadyJudge } from './elan-cli.js';

const head = '123456789abc123456789abc123456789abc1234';
const context = { unit: '42', result: { ok: true, summary: 'ready' }, pack: { judges: {} }, world: {} } as any;

test('pr-ready requires a green receipt for the current head, not merely a non-draft PR', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-ready-'));
  let current = { state: 'OPEN', isDraft: false, headRefOid: head };
  const judge = createPrReadyJudge(async () => current, dir);
  expect((await judge('probe:pr-ready', context)).ok).toBe(false);
  const lane = join(dir, '42-123456789abc-host');
  mkdirSync(lane);
  writeFileSync(join(lane, 'receipt.json'), JSON.stringify({ pr: 42, head, steps: [{ name: 'focused', exit: 1 }] }));
  expect((await judge('probe:pr-ready', context)).ok).toBe(false);
  writeFileSync(join(lane, 'receipt.json'), JSON.stringify({ pr: 42, head, steps: [{ name: 'focused', exit: 0 }] }));
  expect((await judge('probe:pr-ready', context)).ok).toBe(true);
  current = { ...current, headRefOid: 'abcdef123456abcdef123456abcdef123456abcd' };
  expect((await judge('probe:pr-ready', context)).ok).toBe(false);
  current = { ...current, headRefOid: head, isDraft: true };
  expect((await judge('probe:pr-ready', context)).ok).toBe(false);
  current = { ...current, isDraft: false, state: 'CLOSED' };
  expect((await judge('probe:pr-ready', context)).ok).toBe(false);
});

test('a moving head or unavailable GitHub cannot complete the unit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-ready-race-'));
  const lane = join(dir, '42-123456789abc-host');
  mkdirSync(lane);
  writeFileSync(join(lane, 'receipt.json'), JSON.stringify({ pr: 42, head, steps: [{ name: 'focused', exit: 0 }] }));
  let calls = 0;
  const judge = createPrReadyJudge(async () => ({ state: 'OPEN', isDraft: false, headRefOid: ++calls === 1 ? head : 'abcdef123456abcdef123456abcdef123456abcd' }), dir);
  expect((await judge('probe:pr-ready', context)).ok).toBe(false);
  const down = createPrReadyJudge(async () => { throw new Error('offline'); }, dir);
  expect(await down('probe:pr-ready', context)).toEqual({ ok: null, evidence: 'PR 42 readiness unavailable: offline' });
});
