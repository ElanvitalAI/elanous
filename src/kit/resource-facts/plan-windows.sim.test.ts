// CLAUDE-WINDOW-TIGHTEST — 12-22: the relay read Claude's empty Fable window (0 %) as Claude's room while «all models», the window its
// opus turns spend from, was at 67 % and would have run past its 80 % cap.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { liveRelayPolicy, relayPayerFactor } from '../../llm/brain-relay/policy.js';
import { llmMixPath, paceRowsWithBudgets, parseMix, payerFactors, payerPace } from './llm-mix.js';

const NOW = Date.parse('2026-12-22T08:00:00Z');
const END = Date.parse('2026-12-27T00:00:00Z');
const mix = parseMix(parse(readFileSync(llmMixPath(), 'utf8'))).policy!;
const CAP = mix.usageCurve!.points.claude!.find(([, factor]) => factor === 0)![0];
const read = (rows: [string, string, number | null][]) => {
  const pace = paceRowsWithBudgets(rows.map(([provider, account, usedPercent]) => ({ provider, account, status: 'ok', usedPercent, resetsAt: END })) as never, {}, mix, NOW);
  return { pace, factors: payerFactors(pace, mix, null, NOW) };
};

test('Claude at the cap of the window every model spends from is closed, however empty the window of one model is', () => {
  const open = read([['claude', 'all models', 30], ['claude', 'Fable', 0]]).factors;
  const full = read([['claude', 'all models', CAP], ['claude', 'Fable', 0]]).factors;
  expect(open.claude).not.toBe(0);
  expect(full.claude).toBe(0);
  const relay = liveRelayPolicy().policy.backends.claude!;
  expect(relayPayerFactor(relay.payer, p => full[p] ?? null)).toBe(0);
});

test('one model at its own cap does not close the others · without the shared window every row that came counts', () => {
  expect(read([['claude', 'all models', 30], ['claude', 'Fable', 100]]).factors.claude).not.toBe(0);
  expect(read([['claude', 'renamed', CAP], ['claude', 'Fable', 0]]).factors.claude).toBe(0);
});

test('the tighter of two plan windows decides · accounts stay a choice (the best one decides)', () => {
  const r = read([['zai', 'plan-5h', 0], ['zai', 'plan-week', 100], ['openai-codex', 'default', 100], ['openai-codex', 'third', 10]]);
  expect(r.factors.zai).toBe(0);
  expect(r.factors['openai-codex']).not.toBe(0);
  const c = read([['claude', 'all models', 67], ['claude', 'Fable', 0]]);
  expect(payerPace(c.pace, 'claude', mix)!).toBeGreaterThan(mix.pacing.hotAbove);
});
