// LLM-WINDOW-RESET-EVENT scene (대표 12-10 «codex 가 또 리셋됐다 · 감지되어 바로 반영»): a synthetic codex account at 100 % →
// its resetsAt passes → the pulse wakes the 연료관 (fuel-reset) → ONE llm.window.reset → the level leaves L3 at once (no
// dwell) → the router routes it again; a read failure (status error / used unknown) is never a reset. Literals only (rule 11).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetLlmAccountPackCache } from '../kit/resource-facts/llm-accounts.js';
import { llmAccountDecision, resetAppliedBeats, resetLlmDecisionCache } from '../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../kit/resource-facts/llm-pack.js';
import type { JournalRow } from '../loop-agent/journal.js';
import { accountEntries, type UsageAccount } from './fuel.js';
import { runFuelPhase, type FuelPhasePorts } from './fuel-phase-run.js';
import { dueSubAgents, worldEvents } from './subagents.js';
import { detectWindowResets, resetWakeDue } from '../kit/resource-facts/llm-window-reset.js';

const ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
const saved: Record<string, string | undefined> = {};
let dir = '';
beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'window-reset-sim-'));
  writeFileSync(join(dir, 'pack.yaml'), llmAccountsViewYaml());
  process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml');
  process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
  process.env.ELANOUS_STATE_DIR = join(dir, 'state');
  resetLlmAccountPackCache(); resetLlmDecisionCache(); resetAppliedBeats();
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  rmSync(dir, { recursive: true, force: true });
});

const BASE = Date.now();
const at = (min: number) => new Date(BASE + min * 60_000);
const RESET = BASE + 10 * 60_000; // the synthetic default window resets at +10 min
const POL = { recoverMinPct: 30, wakeAfterMs: 30_000, retryMs: 2 * 60_000 };

function world() {
  const w = {
    rows: { team: { used: 20 as number | null, status: 'ok' as UsageAccount['status'] }, third: { used: 20 as number | null, status: 'ok' as UsageAccount['status'] }, default: { used: 100 as number | null, status: 'ok' as UsageAccount['status'] } } as Record<string, { used: number | null; status: UsageAccount['status'] }>,
    resetsAt: RESET as number,
    sent: {} as Record<string, string>,
    journal: [] as JournalRow[],
    announced: [] as string[],
    usage(): UsageAccount[] { return Object.entries(w.rows).map(([account, r]) => ({ provider: 'codex', account, usedPercent: r.used, status: r.status, ...(account === 'default' ? { resetsAt: w.resetsAt } : {}) })); },
    ports(now: Date): FuelPhasePorts {
      return {
        now, day: now.toISOString().slice(0, 10), sent: { ...w.sent }, mark: (k, v) => { w.sent[k] = v; },
        usage: () => w.usage(), credits: () => ({}), maintenance: () => false,
        raise: () => null, decided: () => null, journal: (rows) => { w.journal.push(...rows); },
        announce: (_k, body) => { w.announced.push(body); },
      };
    },
    tick(now: Date) { resetLlmDecisionCache(); return runFuelPhase(w.ports(now)); },
  };
  return w;
}
const level = (now: Date, id = 'openai-codex:default') => { resetLlmDecisionCache(); return llmAccountDecision('sim', now).accounts.find(a => `${a.provider}:${a.account}` === id); };

describe('LLM-WINDOW-RESET-EVENT — reset → one event → routing back', () => {
  test('used 100 % → resetsAt passes → precise wake → ONE llm.window.reset · L3 → L0 at once · routable again', () => {
    const w = world();
    w.tick(at(0));
    expect(level(at(0))?.level).toBe('L3');
    expect(level(at(0))?.subscriptionRoutable).toBe(false);
    // before the reset time: no wake; 30 s after it the snapshot (taken at +0) is stale → the pulse raises fuel-reset
    const snap = { ts: BASE, accounts: w.usage() };
    expect(resetWakeDue(snap, RESET + 10_000, POL)).toEqual([]);
    expect(resetWakeDue(snap, RESET + 31_000, POL)).toEqual(['openai-codex:default']);
    const rows = accountEntries(snap, RESET + 31_000, POL);
    expect(rows.every(r => r.facts.stale === true)).toBe(true);
    const ev = worldEvents([], { fuelReset: true });   // the reset wake alone (rows at 100 % would also raise fuel-90)
    expect(ev.has('fuel-reset')).toBe(true);
    expect(dueSubAgents(ev, { fuel: at(5).toISOString() }, RESET + 31_000).map(s => `${s.spec.id} ${s.why}`)).toContain("fuel event fuel-reset");
    // the refreshed snapshot: the window opened (used 0 %, next reset a week out)
    w.rows.default = { used: 0, status: 'ok' }; w.resetsAt = RESET + 7 * 86_400_000;
    const r1 = w.tick(at(10.6));
    expect(r1.resets?.map(r => [r.id, r.beforeUsedPercent, r.afterUsedPercent, r.why])).toEqual([['openai-codex:default', 100, 0, 'reset-time-passed']]);
    expect(level(at(10.6))?.level).toBe('L0');            // no dwell wait — a reset is a fact
    expect(level(at(10.6))?.subscriptionRoutable).toBe(true);
    expect(w.journal.filter(j => j.action === 'llm.window.reset').length).toBe(1);
    expect(w.announced.length).toBe(1);
    expect(w.announced[0]).toContain('openai-codex:default');
    // the snapshot is fresh again → no wake · the next pass is no second event
    expect(resetWakeDue({ ts: at(10.6).getTime(), accounts: w.usage() }, at(11).getTime(), POL)).toEqual([]);
    expect(w.tick(at(12)).resets).toBeUndefined();
    expect(w.journal.filter(j => j.action === 'llm.window.reset').length).toBe(1);
  });

  test('a read failure is never a reset: status error / used unknown holds the last observation; the true read later still counts once', () => {
    const w = world();
    w.tick(at(0));
    w.rows.default = { used: null, status: 'error' };
    expect(w.tick(at(11)).resets).toBeUndefined();
    expect(level(at(11))?.level).toBe('L3');
    w.rows.default = { used: 0, status: 'unknown' };
    expect(w.tick(at(12)).resets).toBeUndefined();
    expect(level(at(12))?.level).toBe('L3');
    w.rows.default = { used: 3, status: 'ok' }; w.resetsAt = RESET + 7 * 86_400_000;
    expect(w.tick(at(13)).resets?.length).toBe(1);
    expect(level(at(13))?.level).toBe('L0');
  });

  test('pure detector: a small dip before the reset time is noise; a ≥ 30-pt drop (reset credit) is a reset', () => {
    const prev = { 'openai-codex:team': { used: 90, resetsAt: RESET, at: BASE } };
    const u = (used: number): UsageAccount[] => [{ provider: 'codex', account: 'team', usedPercent: used, status: 'ok', resetsAt: RESET }];
    expect(detectWindowResets(prev, u(85), BASE + 60_000, POL).resets).toEqual([]);
    expect(detectWindowResets(prev, u(40), BASE + 60_000, POL).resets.map(r => r.why)).toEqual(['used-drop']);
    expect(detectWindowResets(prev, null, RESET + 60_000, POL).next).toEqual(prev);
  });
});

describe('LLM-WINDOW-RESET-EVENT — review edges (terra 12-10)', () => {
  test('a passed reset time is consumed once: the provider still naming it with 90 → 89 → 88 is no event (no dwell bypass, no repeat line)', () => {
    let obs = { 'openai-codex:team': { used: 90, resetsAt: RESET, at: BASE } } as Record<string, { used: number; resetsAt: number | null; at: number }>;
    const u = (used: number, r: number): UsageAccount[] => [{ provider: 'codex', account: 'team', usedPercent: used, status: 'ok', resetsAt: r }];
    let events = 0;
    for (const [m, used] of [[11, 89], [12, 88], [13, 87]] as const) { const d = detectWindowResets(obs, u(used, RESET), BASE + m * 60_000, POL); events += d.resets.length; obs = d.next; }
    expect(events).toBe(0);
    // 90 → 89 on the old reset, then the SAME 89 on a new reset → the roll alone is the reset (one event)
    const same = detectWindowResets(obs, u(87, RESET + 7 * 86_400_000), BASE + 13.5 * 60_000, POL);
    expect(same.resets.map(r => [r.why, r.beforeUsedPercent, r.afterUsedPercent])).toEqual([['reset-time-passed', 87, 87]]);
    // the provider rolls the window (a later reset) → exactly one event
    const d = detectWindowResets(obs, u(0, RESET + 7 * 86_400_000), BASE + 14 * 60_000, POL);
    expect(d.resets.map(r => r.why)).toEqual(['reset-time-passed']);
    expect(detectWindowResets(d.next, u(1, RESET + 7 * 86_400_000), BASE + 15 * 60_000, POL).resets).toEqual([]);
  });
  test('a refresh after the reset that still names the passed reset is known-wrong: wake again every retry_every (also 40 min later), never right after the refresh', () => {
    const stale = { ts: RESET + 40_000, accounts: [{ provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' as const, resetsAt: RESET }] };
    expect(resetWakeDue(stale, RESET + 60_000, POL)).toEqual([]);
    expect(resetWakeDue(stale, RESET + 3 * 60_000, POL)).toEqual(['openai-codex:default']);
    const late = { ts: RESET + 40 * 60_000, accounts: stale.accounts };
    expect(resetWakeDue(late, RESET + 41 * 60_000, POL)).toEqual([]);
    expect(resetWakeDue(late, RESET + 42 * 60_000, POL)).toEqual(['openai-codex:default']);
    const rolled = { ts: RESET + 3 * 60_000, accounts: [{ provider: 'codex', account: 'default', usedPercent: 0, status: 'ok' as const, resetsAt: RESET + 7 * 86_400_000 }] };
    expect(resetWakeDue(rolled, RESET + 4 * 60_000, POL)).toEqual([]);
  });
});
