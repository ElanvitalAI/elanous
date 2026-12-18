// REVIEW-ROUTE-HONORS-MIX scenes (대표 12-17 02:4x «grok 도 리뷰에 참여 가능» · OP 승인 05:4x): 12-17 04:35~ the adaptive split chose grok
// and claude-acp but every run went to terra — the router held grok behind «fallback only after 2× terra overload» and the brain door
// held claude on a 12-14 quota row nothing could clear (no Claude review ran, so no success came).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickRoute, type RoutePolicy } from '../../llm-route/router.js';
import { loadClaudeHandsPolicy, type ClaudeHandsPolicy, type FuelSample } from '../claude-hands/index.js';
import { fuelReleasesHold, liveClaudeAccounts, type FuelDoorPort } from './claude-fuel.js';
import { loadReviewMixPolicy } from './index.js';

const NOW = Date.UTC(2026, 11, 16, 21, 0);
const H = 3_600_000;
const policy: RoutePolicy = {
  version: 1, capPct: 95, alarmTo: 'OP', // 출처: #47055 scene policy (the router's account cap · not a live value)
  routes: {
    'terra-default': { provider: 'codex', accounts: ['default'], engine: 'terra', model: 'terra', cost: 'subscription' },
    grok: { provider: 'grok', accounts: ['default'], engine: 'grok', model: 'grok', cost: 'subscription' },
  },
  uses: { review: { order: ['terra-default', 'grok'], whenAllDown: 'wait',
    rules: { grok: { afterFailures: { engine: 'terra', class: 'overload', count: 2 } } } } }, // 출처: #47055 the shipped review rule shape (route-store.ts)
};
const pick = (prefer?: string[]) => pickRoute({ policy, use: 'review', usage: [], health: {}, nowMs: NOW, ...(prefer ? { prefer } : {}) });

describe('REVIEW-ROUTE-HONORS-MIX ① · the router honors the mix', () => {
  test('primary grok (mix order grok first) → the grok route · no «fallback only after» skip', () => {
    const p = pick(['grok', 'terra']);
    expect(p.route).toBe('grok');
    expect(p.skipped.some((s) => s.reason.startsWith('fallback only after'))).toBe(false);
  });
  test('grok reached only as a fallback (not a mix member) → the old rule still binds', () => {
    const p = pick(['terra']);
    expect(p.route).toBe('terra-default');
    const onlyGrok = pickRoute({ policy, use: 'review', usage: [], health: {}, nowMs: NOW, prefer: ['terra'], exclude: ['terra-default'] });
    expect(onlyGrok.route).toBeNull();
    expect(onlyGrok.skipped.find((s) => s.route === 'grok')?.reason).toContain('fallback only after');
  });
});

const sample = (account: string, used: number, extra: Partial<FuelSample> = {}): FuelSample => ({
  account, at: NOW, status: 'allowed', overage: false, windows: { seven_day: { used, resetsAt: NOW + 100 * H, status: 'allowed' } }, ...extra,
});

describe('REVIEW-ROUTE-HONORS-MIX ② · a same-account fresh sample clears its quota hold', () => {
  test('pure rule: same account · allowed · used < stop_at · fresh → release; otherwise keep', () => {
    expect(fuelReleasesHold(sample('default', 0.25), 'default', 0.8, NOW)).toBe(true);
    expect(fuelReleasesHold(sample('third', 0.25), 'default', 0.8, NOW)).toBe(false); // another account never clears it
    expect(fuelReleasesHold(sample('default', 0.85), 'default', 0.8, NOW)).toBe(false);
    expect(fuelReleasesHold(sample('default', 0.2, { windows: { seven_day: { used: 0.2, resetsAt: NOW + H, status: 'rejected' } } }), 'default', 0.8, NOW)).toBe(false);
    expect(fuelReleasesHold(sample('default', 0.2, { overage: true }), 'default', 0.8, NOW)).toBe(false);
    expect(fuelReleasesHold(sample('default', 0.2, { windows: { seven_day: { used: 0.2, resetsAt: NOW + 100 * H, status: 'allowed' }, five_hour: { used: 0.95, resetsAt: NOW + H, status: 'allowed' } } }), 'default', 0.8, NOW, 0.9)).toBe(false); // 출처: #47115 hands.yaml five_hour_hold 0.90
    expect(fuelReleasesHold({ ...sample('default', 0.2), at: NOW - 60 * 60_000 }, 'default', 0.8, NOW)).toBe(false); // a cached sample is not a fresh proof
  });
  test('live pool: the probe of default with room reports ok on default only · third (rejected) keeps its hold', () => {
    const root = mkdtempSync(join(tmpdir(), 'route-honors-mix-'));
    try {
      const reported: string[] = [];
      const holds = new Set(['claude:default', 'claude:third']);
      const door: FuelDoorPort = { holdNow: (p, a) => (holds.has(`${p}:${a}`) ? 'quota on the account since 2026-12-14 02:29Z' : null), reportOk: (p, a) => { reported.push(`${p}:${a}`); } };
      const base = loadClaudeHandsPolicy();
      const hands: ClaudeHandsPolicy = { ...base, accounts: { default: { hands: false, review: true, resetHint: null }, third: { hands: true, review: true, resetHint: null } } };
      liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, identity: (home) => ({ email: `${home}@example.test`, orgId: 'org' }), door,
        probe: (account) => account === 'default' ? sample('default', 0.25) : sample('third', 1, { windows: { seven_day: { used: 1, resetsAt: NOW + 30 * H, status: 'rejected' } } }) },
      loadReviewMixPolicy(), hands, NOW);
      expect(reported).toEqual(['claude:default']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// OP 12-17 05:5x: an account-less ('*') quota row + default's fresh ok → only the default question passes · third (its own sample
// rejected) stays held · the provider-wide question stays held (the '*' row is not cleared).
describe("REVIEW-ROUTE-HONORS-MIX ② · the '*' hold is passed for default only", () => {
  test("'*' quota (msb1 · no account) + ok on default (mshq) → default passes · third held · '*' held", () => {
    const { foldBrainFacts } = require('../brain-door/ledger.js') as typeof import('../brain-door/ledger.js');
    const { holdOf } = require('../brain-door/door.js') as typeof import('../brain-door/door.js');
    const { loadBrainDoorPolicy } = require('../brain-door/policy.js') as typeof import('../brain-door/policy.js');
    const doorPolicy = loadBrainDoorPolicy().policy!;
    const iso = (ms: number) => new Date(ms).toISOString();
    const book = foldBrainFacts([
      { event: 'brain-observed', at: iso(NOW - 60 * H), by: 'brain-door', host: 'msb1', provider: 'claude', route: 'probe:claude', consumer: 'brain-door.probe-hosts',
        fact: 'fail', class: 'quota', error: 'Claude Code has reached its subscription limit', resetAt: iso(NOW + 30 * H) },
      { event: 'brain-observed', at: iso(NOW - 60_000), by: 'brain-door', host: 'mshq', provider: 'claude', route: 'probe:claude-fuel', consumer: "review-mix.claude-fuel release scope=default basis='*' row",
        account: 'default', fact: 'ok' },
    ] as never);
    expect(holdOf(book, doorPolicy, 'mshq', 'claude', 'default', NOW)).toBeNull();
    expect(holdOf(book, doorPolicy, 'mshq', 'claude', 'third', NOW)).toContain('quota');
    expect(holdOf(book, doorPolicy, 'mshq', 'claude', '*', NOW)).toContain('quota');
  });
  test('the release row names its scope and basis', () => {
    const root = mkdtempSync(join(tmpdir(), 'route-honors-mix-row-'));
    try {
      const consumers: string[] = [];
      const held = 'quota on the account since 2026-12-14 02:29Z until 2026-12-18 00:00Z';
      const door: FuelDoorPort = { holdNow: () => held, reportOk: (_p, _a, consumer) => { consumers.push(consumer); } };
      const base = loadClaudeHandsPolicy();
      const hands: ClaudeHandsPolicy = { ...base, accounts: { default: { hands: false, review: true, resetHint: null } } };
      liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, identity: (home) => ({ email: `${home}@example.test`, orgId: 'org' }), door, probe: () => sample('default', 0.25) }, loadReviewMixPolicy(), hands, NOW);
      expect(consumers[0]).toContain('scope=default');
      expect(consumers[0]).toContain("basis='*' row");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// #47115 r1 m1 · m3: the real BrainDoor on an isolated ledger — quota hold → released for default only; a non-quota hold is not touched.
describe('REVIEW-ROUTE-HONORS-MIX ② · real door transition (isolated ledger)', () => {
  const realDoor = (root: string) => {
    const { BrainDoor, liveDoorIo } = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
    const door = new BrainDoor({ ...liveDoorIo(root), now: () => NOW });
    const port: FuelDoorPort = { holdNow: (p, a) => door.holdNow('mshq', p, a), holdClasses: (p, a) => door.holdsNow('mshq', p, a).map((h) => h.cls),
      reportOk: (p, a, consumer) => { door.report({ host: 'mshq', candidate: { id: 'probe:claude-fuel', provider: p, account: a }, result: { ok: true }, consumer }); } };
    return { door, port, ledger: liveDoorIo(root).ledgerPath };
  };
  const seed = (ledger: string, cls: string, agoH = 60, host = 'msb1') => {
    const { mkdirSync, appendFileSync } = require('node:fs') as typeof import('node:fs');
    mkdirSync(join(ledger, '..'), { recursive: true });
    appendFileSync(ledger, `${JSON.stringify({ event: 'brain-observed', at: new Date(NOW - agoH * H).toISOString(), by: 'brain-door', host, provider: 'claude', route: 'probe:claude',
      consumer: 'brain-door.probe-hosts', fact: 'fail', class: cls, error: cls === 'quota' ? 'Claude Code has reached its subscription limit' : cls === 'auth' ? 'Authentication required' : 'empty reply', resetAt: cls === 'quota' ? new Date(NOW + 30 * H).toISOString() : null })}\n`);
  };
  const hands = (): ClaudeHandsPolicy => ({ ...loadClaudeHandsPolicy(), accounts: { default: { hands: false, review: true, resetHint: null }, third: { hands: true, review: true, resetHint: null } } });
  const probe = (account: string) => account === 'default' ? sample('default', 0.25) : sample('third', 1, { windows: { seven_day: { used: 1, resetsAt: NOW + 30 * H, status: 'rejected' } } });
  test('quota (\'*\' · msb1) → after the default probe: default passes · third held · \'*\' held', () => {
    const root = mkdtempSync(join(tmpdir(), 'rhm-door-'));
    try {
      const { door, port, ledger } = realDoor(root); seed(ledger, 'quota');
      expect(door.holdNow('mshq', 'claude', 'default')).toContain('quota');
      liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, identity: (home) => ({ email: `${home}@example.test`, orgId: 'org' }), door: port, probe }, loadReviewMixPolicy(), hands(), NOW);
      expect(door.holdNow('mshq', 'claude', 'default')).toBeNull();
      expect(door.holdNow('mshq', 'claude', 'third')).toContain('quota');
      expect(door.holdNow('mshq', 'claude', '*')).toContain('quota');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('an older auth hold under a newer quota hold → no release · both holds stay (OP 12-17)', () => {
    const root = mkdtempSync(join(tmpdir(), 'rhm-door-a-'));
    try {
      const { door, port, ledger } = realDoor(root);
      seed(ledger, 'auth', 70, 'mshq'); seed(ledger, 'quota', 60);
      const classes = door.holdsNow('mshq', 'claude', 'default').map((h) => h.cls);
      expect(classes).toContain('quota'); expect(classes).toContain('auth');
      liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, identity: (home) => ({ email: `${home}@example.test`, orgId: 'org' }), door: port, probe }, loadReviewMixPolicy(), hands(), NOW);
      const after = door.holdsNow('mshq', 'claude', 'default').map((h) => h.cls);
      expect(after).toContain('quota'); expect(after).toContain('auth');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('a non-quota hold (unusable) is not cleared by a fuel sample', () => {
    const root = mkdtempSync(join(tmpdir(), 'rhm-door-u-'));
    try {
      const { door, port, ledger } = realDoor(root); seed(ledger, 'unusable');
      const before = door.holdNow('mshq', 'claude', 'default');
      liveClaudeAccounts({ stateRoot: root, loggedIn: () => true, identity: (home) => ({ email: `${home}@example.test`, orgId: 'org' }), door: port, probe }, loadReviewMixPolicy(), hands(), NOW);
      expect(door.holdNow('mshq', 'claude', 'default')).toBe(before);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// #47115 r1c should (core): a '*' question vs a NAMED account's quota row — answered by that account's own ok.
describe("REVIEW-ROUTE-HONORS-MIX · '*' question and named quota rows", () => {
  const { foldBrainFacts } = require('../brain-door/ledger.js') as typeof import('../brain-door/ledger.js');
  const { holdOf } = require('../brain-door/door.js') as typeof import('../brain-door/door.js');
  const { loadBrainDoorPolicy } = require('../brain-door/policy.js') as typeof import('../brain-door/policy.js');
  const iso = (ms: number) => new Date(ms).toISOString();
  const fail = (account?: string) => ({ event: 'brain-observed', at: iso(NOW - 60 * H), by: 'brain-door', host: 'msb1', provider: 'claude', route: 'probe:claude', consumer: 'scene',
    ...(account ? { account } : {}), fact: 'fail', class: 'quota', error: 'subscription limit', resetAt: iso(NOW + 30 * H) });
  const ok = { event: 'brain-observed', at: iso(NOW - 60_000), by: 'brain-door', host: 'mshq', provider: 'claude', route: 'probe:claude-fuel', consumer: 'scene', account: 'default', fact: 'ok' };
  test("default quota row + default ok → the '*' question passes", () => {
    expect(holdOf(foldBrainFacts([fail('default'), ok] as never), loadBrainDoorPolicy().policy!, 'mshq', 'claude', '*', NOW)).toBeNull();
  });
  test("'*' quota row + default ok → the '*' question stays held", () => {
    expect(holdOf(foldBrainFacts([fail(), ok] as never), loadBrainDoorPolicy().policy!, 'mshq', 'claude', '*', NOW)).toContain('quota');
  });
});
