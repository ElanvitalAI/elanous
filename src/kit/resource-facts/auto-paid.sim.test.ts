// PAID-USE-ALERT — runs that moved to a paid brain by themselves add up over hosts; one notice at $10, then at each doubling; nothing stops.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexAccountsProbe } from '../../secret/codex-cli-mirror.js';
import { logAgentTurnUsage } from '../../llm.js';
import { parseProbe } from '../host-readiness/index.js';
import { AUTO_PAID_DIR, autoPaidDays, recordAutoPaid, watchAutoPaid, type AutoPaidDay } from './auto-paid.js';
import { lintPack } from './llm-accounts.js';

const NOW = new Date('2026-12-22T06:00:00Z'), DAY = '2026-12-22';
let root = '', saved: string | undefined;
beforeEach(() => { root = fs.mkdtempSync(join(tmpdir(), 'auto-paid-')); saved = process.env.ELANOUS_STATE_DIR; });
afterEach(() => { if (saved === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved; fs.rmSync(root, { recursive: true, force: true }); });

test('only a turn that began on a subscription is counted, with its run name and cost', () => {
  process.env.ELANOUS_STATE_DIR = root;
  const usage = { inputTokens: 1000, outputTokens: 100, costUsd: 0.25 } as Parameters<typeof logAgentTurnUsage>[1];
  logAgentTurnUsage('openai/gpt-6-luna', usage, { providerName: 'openrouter', startedOn: 'openai-codex', sessionId: 'tab-1' });
  logAgentTurnUsage('openai/gpt-6-luna', usage, { providerName: 'openrouter', startedOn: 'openrouter', sessionId: 'picked-paid' });
  logAgentTurnUsage('gpt-6.1-terra', usage, { providerName: 'openai-codex', startedOn: 'grok', sessionId: 'still-subscription' });
  const files = fs.readdirSync(root, { recursive: true }).map(String).filter(f => f.endsWith('.jsonl') && f.includes('auto-paid'));
  expect(files.length).toBe(1);
  const rows = fs.readFileSync(join(root, files[0]!), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  expect(rows.map(r => r.provider)).toEqual(['openrouter']);
});

test('the host probe carries the day totals HQ reads (plain node, same text)', () => {
  recordAutoPaid({ provider: 'openrouter', run: 'hand-3', usd: 7 }, NOW, root);
  recordAutoPaid({ provider: 'openrouter', run: 'hand-4', usd: null }, NOW, root);
  const r = spawnSync('bash', ['-c', codexAccountsProbe], { env: { ...process.env, HOME: root, ELANOUS_STATE_DIR: root }, encoding: 'utf8' });
  expect(JSON.parse(parseProbe(r.stdout).auto_paid!)[DAY]).toEqual({ usd: 7, turns: 2, unpriced: 1, first: NOW.toISOString(), last: NOW.toISOString(), runs: { 'hand-3': 7, 'hand-4': 0 }, providers: { openrouter: 7 } });
});

test('two hosts together pass $10: one notice, silence, then one at each doubling; a failed send is retried', () => {
  const add = (dir: string, usd: number): void => recordAutoPaid({ provider: 'openrouter', run: 'tab', usd }, NOW, join(root, dir));
  const day = (dir: string): AutoPaidDay | null => autoPaidDays(fs, join(root, dir, AUTO_PAID_DIR))[DAY] ?? null;
  const sent: Record<string, string> = {}, told: string[] = [];
  let up = true;
  const pass = (): void => watchAutoPaid({ day: DAY, alertUsd: 10, hosts: { HQ: day('a'), 'minim5': day('b'), 'msb1': null }, sent, mark: (k, v) => { sent[k] = v; }, alert: b => { if (up) told.push(b); return up; } });
  add('a', 6); pass(); expect(told).toEqual([]);
  add('b', 5); up = false; pass(); up = true; pass(); pass();
  expect(told.length).toBe(1);
  for (const words of ['$11.00', '2턴', '06:00~06:00 UTC', 'openrouter $11.00', 'HQ tab $6.00', 'minim5 tab $5.00', '재지 못한 호스트: msb1', '막지는 않았습니다']) expect(told[0]).toContain(words);
  add('b', 8); pass(); expect(told.length).toBe(1);
  add('b', 30); pass(); pass(); expect(told.length).toBe(2);
});

test('the amount is a policy value, and a wrong one is named', () => {
  const pack = (value: unknown): string[] => lintPack({ version: 1, providers: {}, auto_paid_alert_usd: value }).errors.filter(e => e.includes('auto_paid'));
  expect(pack(10)).toEqual([]);
  expect(pack('ten').length).toBe(1);
});
