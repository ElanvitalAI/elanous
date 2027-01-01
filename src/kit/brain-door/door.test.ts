// GUARDIAN-BRAIN-ROUTER — the pure door (brainFor · holdOf · classifyBrainError) over literal facts. Expectations are literals,
// not the product's own constants (OP rule 11).
import { describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordBrainObservation } from '../../resource-ledger/resource-ledger.js';
import { BrainDoor, type DoorIo } from './live.js';
import { cellKey, tailBrainFacts } from './ledger.js';
import { brainFor, classifyBrainError, holdOf, type BrainCandidate, type DoorFacts } from './door.js';
import { foldBrainFacts, type BrainFact } from './ledger.js';
import { brainDoorPolicyPath, parseBrainDoorPolicy } from './policy.js';

const policy = (() => { const r = parseBrainDoorPolicy(readFileSync(brainDoorPolicyPath(), 'utf8')); if (!r.policy) throw new Error(r.errors.join(' · ')); return r.policy; })();
const NOW = Date.parse('2026-12-04T00:00:00Z');
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();

const c = (id: string, provider: string, accounts: string[], billing: 'subscription' | 'credit' = 'subscription', model = id, signin: 'claude' | 'agy' | null = null): BrainCandidate =>
  ({ id, provider, accounts, billing, model, signin });
const TERRA = (a: string) => c(`terra-${a}`, 'codex', [a], 'subscription', 'gpt-6.1-terra');
const CLAUDE = c('claude-acp', 'claude', [], 'subscription', 'opus', 'claude');
const AGY = c('gemini-acp', 'agy', [], 'subscription', 'gemini-4-hydrogen-high', 'agy');
const GROK = c('grok', 'grok', ['default']);
const OR = c('luna-openrouter', 'openrouter', ['default'], 'credit', 'openai/gpt-6-luna');

const facts = (over: Partial<DoorFacts> & { events?: BrainFact[] } = {}): DoorFacts => ({
  book: foldBrainFacts(over.events ?? []),
  usage: over.usage ?? [],
  caps: over.caps ?? { 'grok:default': 80, 'codex:team': 100, 'codex:third': 100, 'codex:default': 100 },
  defaultCapPct: 95,
  pace: over.pace ?? {},
  ...(over.veto ? { veto: over.veto } : {}), ...(over.usageHost ? { usageHost: over.usageHost } : {}),
});
const ev = (e: Partial<BrainFact> & Pick<BrainFact, 'host' | 'provider' | 'fact'>): BrainFact => ({ event: 'brain-observed', at: at(-1), by: 'test', ...e } as BrainFact);
const testFacts = (): ReturnType<DoorIo['buildFacts']> => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} });

test('real ledger keeps login-scoped quota and host-scoped authentication holds together', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-merge-regression-'));
  const path = join(dir, 'facts.jsonl');
  const a = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const b = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  try {
    for (const event of [
      ev({ host: 'host-a', provider: 'claude', fact: 'signin', signedIn: true, loginHash: a, at: at(-3) }),
      ev({ host: 'host-b', provider: 'claude', fact: 'signin', signedIn: true, loginHash: b, at: at(-3) }),
      ev({ host: 'host-c', provider: 'claude', fact: 'signin', signedIn: true, loginHash: a, at: at(-3) }),
      ev({ host: 'host-a', provider: 'claude', fact: 'fail', class: 'quota', loginHash: a, at: at(-2), resetAt: '2026-12-09T04:00:00.000Z' }),
      ev({ host: 'host-b', provider: 'claude', fact: 'fail', class: 'auth', at: at(-1) }),
    ]) recordBrainObservation(event, path);
    const door = new BrainDoor({ ledgerPath: path, now: () => NOW, gradeSteps: () => [], append: fact => recordBrainObservation(fact, path),
      buildFacts: () => testFacts() });
    expect(door.holdNow('host-a', 'claude', '*')).toContain('quota');
    expect(door.holdNow('host-b', 'claude', '*')).toContain('auth');
    expect(door.holdNow('host-c', 'claude', '*')).toContain('quota');
    recordBrainObservation(ev({ host: 'host-b', provider: 'claude', fact: 'signin', signedIn: true, loginHash: b, at: at(0) }), path);
    const refreshed = new BrainDoor({ ledgerPath: path, now: () => NOW, gradeSteps: () => [], append: fact => recordBrainObservation(fact, path),
      buildFacts: () => testFacts() });
    expect(refreshed.holdNow('host-b', 'claude', '*')).toBeNull();
    expect(refreshed.holdNow('host-a', 'claude', '*')).toContain('quota');
    expect(refreshed.holdNow('host-c', 'claude', '*')).toContain('quota');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('live probe hashes the default home login and fails closed on unreadable or broken records', () => {
  const home = mkdtempSync(join(tmpdir(), 'brain-probe-home-'));
  try {
    const run = () => {
      const child = spawnSync(process.execPath, ['-e', `import { liveProbePorts } from './src/kit/brain-door/probe.ts'; console.log(JSON.stringify([liveProbePorts().loginHash?.('claude'), liveProbePorts().loginHash?.('codex')]));`],
        { cwd: process.cwd(), env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
      expect(child.status).toBe(0);
      return JSON.parse(child.stdout.trim());
    };
    expect(run()).toEqual([null, null]);
    writeFileSync(join(home, '.claude.json'), '{broken');
    expect(run()).toEqual([null, null]);
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: ' fixture-account ' } }));
    expect(run()).toEqual(['53718409651c008228060d9975aa648d234f18e22915e43961e1f0774b630dee', null]);
    expect(run()).toEqual(['53718409651c008228060d9975aa648d234f18e22915e43961e1f0774b630dee', null]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('body fault keeps its login hash and diagnostic without holding the account', () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-merge-'));
  try {
    const ledgerPath = join(root, 'events.jsonl');
    const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [], append: fact => recordBrainObservation(fact, ledgerPath),
      buildFacts: () => testFacts() });
    const hash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const result = door.report({ host: 'host-a', candidate: { id: 'claude-acp', provider: 'claude' },
      result: { ok: false, error: "test named You've hit your usage limit failed" }, consumer: 'sim', loginHash: hash, fromBody: true });
    expect(result.class).toBe('unknown');
    const book = tailBrainFacts(ledgerPath, null).book;
    expect(book.get(cellKey('host-a', 'claude', '*'))?.failures).toMatchObject([{ loginHash: hash, class: 'unknown', looksLike: 'quota' }]);
    expect(door.holdNow('host-a', 'claude', '*')).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('persisted quota hold follows the same login across hosts on repeated reads', () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-login-hold-'));
  try {
    const ledgerPath = join(root, 'events.jsonl');
    const a = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const b = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    for (const event of [
      ev({ host: 'host-a', provider: 'claude', fact: 'fail', class: 'quota', loginHash: a, resetAt: '2026-12-09T04:00:00.000Z' }),
      ev({ host: 'host-b', provider: 'claude', fact: 'signin', signedIn: true, loginHash: b }),
      ev({ host: 'host-c', provider: 'claude', fact: 'signin', signedIn: true, loginHash: a }),
    ]) recordBrainObservation(event, ledgerPath);
    const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [], append: fact => recordBrainObservation(fact, ledgerPath),
      buildFacts: () => testFacts() });
    for (let i = 0; i < 2; i++) {
      expect(door.holdNow('host-a', 'claude', '*')).toContain('quota');
      expect(door.holdNow('host-b', 'claude', '*')).toBeNull();
      expect(door.holdNow('host-c', 'claude', '*')).toContain('quota');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a long-lived door learns a later quota and releases it at expiry', () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-late-quota-'));
  try {
    const ledgerPath = join(root, 'events.jsonl');
    const loginHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const resetAt = '2026-12-09T04:00:00.000Z';
    let now = NOW;
    recordBrainObservation(ev({ host: 'host-b', provider: 'claude', fact: 'signin', signedIn: true, loginHash }), ledgerPath);
    const door = new BrainDoor({ ledgerPath, now: () => now, gradeSteps: () => [], append: fact => recordBrainObservation(fact, ledgerPath),
      buildFacts: () => testFacts() });
    expect(door.holdNow('host-b', 'claude', '*')).toBeNull();
    recordBrainObservation(ev({ host: 'host-a', provider: 'claude', fact: 'fail', class: 'quota', loginHash, resetAt }), ledgerPath);
    now += 60 * 60_000; // allow the door's external-ledger refresh interval to pass
    expect(door.holdNow('host-b', 'claude', '*')).toContain('quota');
    expect(door.holdNow('host-b', 'claude', '*')).toContain('quota');
    now = Date.parse(resetAt);
    expect(door.holdNow('host-b', 'claude', '*')).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a named account success does not clear another login quota across hosts', () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-merged-quota-'));
  try {
    const ledgerPath = join(root, 'events.jsonl');
    const a = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const b = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const write = (event: BrainFact) => recordBrainObservation(event, ledgerPath);
    write(ev({ host: 'host-a', provider: 'claude', fact: 'signin', signedIn: true, loginHash: a, at: at(-5) }));
    write(ev({ host: 'host-b', provider: 'claude', fact: 'signin', signedIn: true, loginHash: a, at: at(-5) }));
    write(ev({ host: 'host-c', provider: 'claude', fact: 'signin', signedIn: true, loginHash: b, at: at(-5) }));
    write(ev({ host: 'host-a', provider: 'claude', fact: 'fail', class: 'quota', loginHash: a, at: at(-4), resetAt: '2026-12-09T04:00:00.000Z' }));
    write(ev({ host: 'host-b', provider: 'claude', account: 'third', fact: 'ok', at: at(-3) }));
    write(ev({ host: 'host-c', provider: 'claude', fact: 'ok', at: at(-2) }));
    const door = () => new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [], append: fact => recordBrainObservation(fact, ledgerPath),
      buildFacts: () => testFacts() });
    expect(door().holdNow('host-b', 'claude', '*')).toContain('quota');
    write(ev({ host: 'host-b', provider: 'claude', fact: 'ok', at: at(-1) }));
    expect(door().holdNow('host-b', 'claude', '*')).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a partial quota ledger row is read once completed and remains login scoped', () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-torn-row-'));
  try {
    const path = join(root, 'events.jsonl');
    const a = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const b = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    recordBrainObservation(ev({ host: 'host-b', provider: 'claude', fact: 'signin', signedIn: true, loginHash: b }), path);
    recordBrainObservation(ev({ host: 'host-c', provider: 'claude', fact: 'signin', signedIn: true, loginHash: a }), path);
    const line = JSON.stringify(ev({ host: 'host-a', provider: 'claude', fact: 'fail', class: 'quota', loginHash: a, resetAt: '2026-12-09T04:00:00.000Z' })) + '\n';
    const cut = Math.floor(line.length / 2);
    appendFileSync(path, line.slice(0, cut));
    let state = tailBrainFacts(path, null);
    expect(holdOf(state.book, policy, 'host-c', 'claude', '*', NOW)).toBeNull();
    appendFileSync(path, line.slice(cut));
    state = tailBrainFacts(path, state);
    expect(holdOf(state.book, policy, 'host-b', 'claude', '*', NOW)).toBeNull();
    expect(holdOf(state.book, policy, 'host-c', 'claude', '*', NOW)).toContain('quota');
    state = tailBrainFacts(path, state);
    expect(state.book.get(cellKey('host-a', 'claude', '*'))?.failures).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

describe('brain door', () => {
  test('agy not signed in on aws2 → the next brain; the same brain still thinks on gcp3', () => {
    const events = [ev({ host: 'aws2', provider: 'agy', fact: 'signin', signedIn: false })];
    const onAws2 = brainFor({ role: 'elan', host: 'aws2', candidates: [AGY, CLAUDE], nowMs: NOW }, facts({ events }), policy);
    expect(onAws2.ok && onAws2.id).toBe('claude-acp');
    expect(onAws2.skipped[0]!.why).toContain('not signed in on aws2');
    const onGcp3 = brainFor({ role: 'elan', host: 'gcp3', candidates: [AGY, CLAUDE], nowMs: NOW }, facts({ events }), policy);
    expect(onGcp3.ok && onGcp3.id).toBe('gemini-acp');
  });

  test('Claude at its limit until 12-09 → held on every host until the reset, then back', () => {
    const err = "You've hit your usage limit · try again at 2026-12-09T04:00:00Z";
    const cls = classifyBrainError(err, policy, new Date(NOW));
    expect(cls.class).toBe('quota');
    expect(cls.resetAt).toBe('2026-12-09T04:00:00.000Z');
    const loginHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const events = [ev({ host: 'gcp3', provider: 'claude', fact: 'signin', signedIn: true, loginHash }), ev({ host: 'aws2', provider: 'claude', fact: 'fail', class: 'quota', error: err, resetAt: cls.resetAt, loginHash })];
    const r = brainFor({ role: 'elan', host: 'gcp3', candidates: [CLAUDE, GROK], nowMs: NOW }, facts({ events }), policy);
    expect(r.ok && r.id).toBe('grok');
    expect(r.skipped[0]!.why).toContain('quota on the account');
    const after = brainFor({ role: 'elan', host: 'gcp3', candidates: [CLAUDE, GROK], nowMs: Date.parse('2026-12-09T05:00:00Z') }, facts({ events }), policy);
    expect(after.ok && after.id).toBe('claude-acp');
  });

  test('quota follows the observed login across hosts and expires at reset', () => {
    const a = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const b = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const book = facts({ events: [
      ev({ host: 'host-a', provider: 'claude', fact: 'fail', class: 'quota', loginHash: a, resetAt: '2026-12-09T04:00:00.000Z' }),
      ev({ host: 'host-b', provider: 'claude', fact: 'signin', signedIn: true, loginHash: b }),
      ev({ host: 'host-c', provider: 'claude', fact: 'signin', signedIn: true, loginHash: a }),
    ] }).book;
    expect(holdOf(book, policy, 'host-a', 'claude', '*', NOW)).toContain('quota');
    expect(holdOf(book, policy, 'host-b', 'claude', '*', NOW)).toBeNull();
    expect(holdOf(book, policy, 'host-c', 'claude', '*', NOW)).toContain('quota');
    expect(holdOf(book, policy, 'host-c', 'claude', '*', Date.parse('2026-12-09T04:00:00.000Z'))).toBeNull();
  });

  test.each([
    'codex quota signal observation invalid',
    'codex quota signal owner mismatch',
    'codex quota signal file corrupt',
    'quota metadata unavailable',
  ])('%s supplies no quota hold', (error) => {
    const cls = classifyBrainError(error, policy, new Date(NOW));
    expect(cls).toEqual({ class: 'unknown', resetAt: null });
    const book = facts({ events: [ev({ host: 'reporter', provider: 'codex', account: 'synthetic', fact: 'fail', class: cls.class, error })] }).book;
    expect(holdOf(book, policy, 'reader', 'codex', 'synthetic', NOW)).toBeNull();
  });

  test('an existing quota row caused by a bad observation releases its account', () => {
    const error = 'codex quota signal observation invalid';
    const book = facts({ events: [ev({ host: 'reporter', provider: 'codex', account: 'synthetic', fact: 'fail', class: 'quota', error })] }).book;
    expect(holdOf(book, policy, 'reader', 'codex', 'synthetic', NOW)).toBeNull();
  });

  test('codex rotation: the window that resets soonest is spent first; an account at cap is never taken', () => {
    const usage = [
      { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
      { provider: 'codex', account: 'team', usedPercent: 40, resetsAt: NOW + 5 * 86_400_000, status: 'ok' },
      { provider: 'codex', account: 'third', usedPercent: 30, resetsAt: NOW + 20 * 3_600_000, status: 'ok' },
    ];
    const events = ['default', 'team', 'third'].map(account => ev({ host: 'gcp3', provider: 'codex', account, fact: 'signin', signedIn: true }));
    const pace = { 'codex:team': { state: 'even' as const, endMs: NOW + 5 * 86_400_000 }, 'codex:third': { state: 'cold' as const, endMs: NOW + 20 * 3_600_000 } };
    const r = brainFor({ role: 'implement', host: 'gcp3', candidates: [TERRA('default'), TERRA('team'), TERRA('third')], nowMs: NOW }, facts({ events, usage, pace }), policy);
    expect(r.ok && r.id).toBe('terra-third');
    expect(r.ok && r.why).toContain('rotation');
    expect(r.skipped.find(s => s.id === 'terra-default')!.why).toContain('100% used ≥ cap 100%');
  });

  test('grok at 80% of its week is skipped (accounts.yaml cap)', () => {
    const usage = [{ provider: 'grok', account: 'default', usedPercent: 81, status: 'ok' }];
    const r = brainFor({ role: 'voice', host: 'gcp3', candidates: [GROK, OR], nowMs: NOW }, facts({ usage }), policy);
    expect(r.ok && r.id).toBe('luna-openrouter');
    expect(r.ok && r.billing).toBe('credit');
  });

  test('every subscription out → paid only within the budget; budget spent → all-out refusal', () => {
    const events = [ev({ host: 'gcp3', provider: 'claude', fact: 'signin', signedIn: false })];
    const usage = [{ provider: 'grok', account: 'default', usedPercent: 90, status: 'ok' }];
    const ok = brainFor({ role: 'elan', host: 'gcp3', candidates: [OR, CLAUDE, GROK], nowMs: NOW }, facts({ events, usage }), policy);
    expect(ok.ok && ok.id).toBe('luna-openrouter');
    const spent = brainFor({ role: 'elan', host: 'gcp3', candidates: [OR, CLAUDE, GROK], nowMs: NOW },
      facts({ events, usage, veto: (x) => (x.billing === 'credit' ? 'openrouter:default credits OFF — daily budget 300 reached' : null) }), policy);
    expect(spent.ok).toBe(false);
    expect(!spent.ok && spent.allOut).toBe(true);
    expect(!spent.ok && spent.refused).toContain('daily budget');
  });

  test('subscriptions before credit even when the credit route is listed first', () => {
    const r = brainFor({ role: 'voice', host: 'gcp3', candidates: [OR, GROK], nowMs: NOW }, facts(), policy);
    expect(r.ok && r.id).toBe('grok');
  });

  test('overload mid-run → the receptor holds it 5 minutes; failover walks to the next brain; the cap stops the run', () => {
    const cls = classifyBrainError('529 overloaded_error: server is overloaded', policy, new Date(NOW));
    expect(cls.class).toBe('overload');
    const events = [
      ev({ host: 'gcp3', provider: 'codex', account: 'team', fact: 'signin', signedIn: true, at: at(-2) }),
      ev({ host: 'gcp3', provider: 'codex', account: 'team', fact: 'fail', class: 'overload', at: at(-1) }),
    ];
    const r = brainFor({ role: 'implement', host: 'gcp3', candidates: [TERRA('team'), GROK], tried: [{ id: 'terra-team', error: 'overloaded' }], nowMs: NOW }, facts({ events }), policy);
    expect(r.ok && r.id).toBe('grok');
    const later = brainFor({ role: 'implement', host: 'gcp3', candidates: [TERRA('team'), GROK], nowMs: NOW + 10 * 60_000 }, facts({ events }), policy);
    expect(later.ok && later.id).toBe('terra-team');
    const capped = brainFor({ role: 'implement', host: 'gcp3', candidates: [GROK], tried: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], nowMs: NOW }, facts(), policy);
    expect(!capped.ok && capped.refused).toContain('failover cap');
  });

  test('«tool unavailable» and «no artifact» are failures (host-scoped), a plain task failure holds nothing', () => {
    expect(classifyBrainError('Error: tool unavailable: Bash', policy, new Date(NOW)).class).toBe('unusable');
    expect(classifyBrainError('produced no artifacts (done)', policy, new Date(NOW)).class).toBe('unusable');
    const events = [ev({ host: 'aws2', provider: 'agy', fact: 'fail', class: 'unusable', at: at(-1) }), ev({ host: 'aws2', provider: 'grok', account: 'default', fact: 'fail', class: 'unknown', at: at(-1) })];
    const onAws2 = brainFor({ role: 'elan', host: 'aws2', candidates: [AGY, GROK], nowMs: NOW }, facts({ events }), policy);
    expect(onAws2.ok && onAws2.id).toBe('grok');
    const onGcp3 = brainFor({ role: 'elan', host: 'gcp3', candidates: [AGY, GROK], nowMs: NOW }, facts({ events }), policy);
    expect(onGcp3.ok && onGcp3.id).toBe('gemini-acp');
  });

  test('auth holds until a newer sign-in or success on that host', () => {
    const fail = ev({ host: 'aws2', provider: 'claude', fact: 'fail', class: 'auth', at: at(-30) });
    const held = brainFor({ role: 'elan', host: 'aws2', candidates: [CLAUDE, GROK], nowMs: NOW }, facts({ events: [fail] }), policy);
    expect(held.ok && held.id).toBe('grok');
    const back = brainFor({ role: 'elan', host: 'aws2', candidates: [CLAUDE, GROK], nowMs: NOW }, facts({ events: [fail, ev({ host: 'aws2', provider: 'claude', fact: 'signin', signedIn: true, at: at(-5) })] }), policy);
    expect(back.ok && back.id).toBe('claude-acp');
  });

  // FLEET-MISSION-BRAIN-BY-PACE (12-22): the implement chain
  const CLAUDE_12_20 = ev({ host: 'minim5', provider: 'claude', fact: 'fail', class: 'quota', error: 'reached its subscription limit', resetAt: at(3 * 1440), at: at(-2 * 1440) });
  const week = (account: string, usedPercent: number, seenMin = -1) => ({ provider: 'claude', account, usedPercent, status: 'ok', observedAtMs: NOW + seenMin * 60_000 });
  test('a measured window with room ends an account-less quota hold; a full, stale or missing measurement does not', () => {
    const ask = (usage: DoorFacts['usage'], extra: BrainFact[] = []) => brainFor({ role: 'elan', host: 'gcp3', candidates: [CLAUDE], nowMs: NOW }, facts({ events: [CLAUDE_12_20, ...extra], usage }), policy).ok;
    expect(ask([week('all models', 37), week('Fable', 0)])).toBe(true);
    expect(ask([])).toBe(false);
    expect(ask([week('all models', 97), week('Fable', 0)])).toBe(false);
    expect(ask([week('all models', 37, -2 * 1440)])).toBe(false);
    // a limit hit an hour ago may be the 5-hour window a weekly number says nothing about
    const fresh = ev({ host: 'gcp3', provider: 'claude', fact: 'fail', class: 'quota', error: 'usage limit', resetAt: at(200), at: at(-60) });
    expect(ask([week('all models', 37), week('Fable', 0)], [fresh])).toBe(false);
  });
  test('an account-less quota failure does not hold an account with its own login on the host', () => {
    const own = ev({ host: 'gcp3', provider: 'claude', account: 'third', fact: 'signin', signedIn: true });
    const book = facts({ events: [CLAUDE_12_20, own] }).book;
    expect(holdOf(book, policy, 'gcp3', 'claude', 'third', NOW)).toBeNull();
    expect(holdOf(book, policy, 'gcp3', 'claude', 'default', NOW)).toContain('quota');
    expect(holdOf(facts({ events: [CLAUDE_12_20] }).book, policy, 'gcp3', 'claude', 'third', NOW)).toContain('quota');
  });
  test('implement: an unmeasured sign-in is not «can think» · an unresolved step is shown with its reason', () => {
    const ghost = { ...c('ghost', '?', []), unresolved: '«ghost» names no route' };
    const events = [ev({ host: 'aws8', provider: 'codex', account: 'team', fact: 'signin', signedIn: true })];
    const r = brainFor({ role: 'implement', host: 'aws8', candidates: [ghost, AGY, TERRA('team')], nowMs: NOW }, facts({ events }), policy);
    expect(r.ok && r.id).toBe('terra-team');
    expect(r.skipped).toEqual([{ id: 'ghost', why: '«ghost» names no route' }, { id: 'gemini-acp', why: 'sign-in on aws8 unknown — never measured there' }]);
  });
  test('two hot windows of one model: the slower one is spent, not the one that resets a minute earlier', () => {
    const events = ['team', 'third'].map(account => ev({ host: 'gcp3', provider: 'codex', account, fact: 'signin', signedIn: true }));
    const pace = { 'codex:team': { state: 'hot' as const, endMs: NOW + 60_000, ratio: 1.5 }, 'codex:third': { state: 'hot' as const, endMs: NOW, ratio: 1.6 } };
    const r = brainFor({ role: 'implement', host: 'gcp3', candidates: [TERRA('third'), TERRA('team'), GROK], nowMs: NOW }, facts({ events, pace: { ...pace, 'grok:default': { state: 'even', endMs: NOW, ratio: 0.9 } } }), policy);
    expect(r.ok && r.id).toBe('grok');   // over pace goes after the others
    const codexOnly = brainFor({ role: 'implement', host: 'gcp3', candidates: [TERRA('third'), TERRA('team')], nowMs: NOW }, facts({ events, pace }), policy);
    expect(codexOnly.ok && codexOnly.id).toBe('terra-team');
  });
  test('another vendor pool at its cap does not take a pooled brain out · needs travel with the answer', () => {
    const usage = [{ provider: 'agy', account: 'Claude and GPT models', usedPercent: 100, status: 'ok' }, { provider: 'agy', account: 'Gemini Models', usedPercent: 8, status: 'ok' }];
    const r = brainFor({ role: 'elan', host: 'gcp3', candidates: [{ ...AGY, pool: 'Gemini Models' }], nowMs: NOW, needs: { work: 'implement' } }, facts({ usage }), policy);
    expect(r.ok && r.id).toBe('gemini-acp');
    expect(r.needs).toEqual({ work: 'implement' });
  });
  test('the snapshot of one host says nothing about another host\'s Claude login: no release, no implement work', () => {
    const f = facts({ events: [CLAUDE_12_20], usage: [week('all models', 37), week('Fable', 0)], usageHost: 'hq' });
    const pick = (host: string, role: string, extra: Partial<BrainCandidate> = {}) => brainFor({ role, host, candidates: [{ ...CLAUDE, probed: true, ...extra }], nowMs: NOW, admit: () => null }, f, policy);
    expect(pick('hq', 'implement').ok).toBe(true);
    expect(pick('minim5', 'implement', { host: 'hq' }).ok).toBe(true);   // thinks on HQ through the relay
    expect(pick('minim5', 'implement').skipped).toEqual([{ id: 'claude-acp', why: "the claude account of minim5 is not measured — the usage snapshot is hq's login" }]);
    expect(pick('minim5', 'elan').skipped[0]!.why).toContain('quota');
  });
  test('codex live lease vouches for that account on its host; unleased accounts without a sign-in record remain blocked', () => {
    const events = [ev({ host: 'msb1', provider: 'codex', fact: 'signin', signedIn: true })];
    const f = { ...facts({ events }), leasedAccount: (h: string, p: string) => (h === 'msb1' && p === 'codex' ? 'third' : null) };
    const r = brainFor({ role: 'implement', host: 'msb1', candidates: [TERRA('team'), TERRA('third')], nowMs: NOW }, f, policy);
    expect(r.ok && r.id).toBe('terra-third');
    expect(r.skipped).toEqual([{ id: 'terra-team', why: 'codex account sign-in on msb1 unknown or not signed in' }]);
    const noLease = brainFor({ role: 'implement', host: 'msb1', candidates: [TERRA('team'), TERRA('third')], nowMs: NOW }, facts({ events }), policy);
    expect(noLease.ok).toBe(false);
    const otherHost = brainFor({ role: 'implement', host: 'minim5', candidates: [TERRA('third')], nowMs: NOW }, f, policy);
    expect(otherHost.ok).toBe(false);
    expect(otherHost.skipped).toEqual([{ id: 'terra-third', why: 'codex account sign-in on minim5 unknown or not signed in' }]);
  });
});

test('explicit codex sign-out overrides a recent account success', () => {
  const events = [
    ev({ host: 'msb1', provider: 'codex', account: 'team', fact: 'signin', signedIn: true, at: at(-2) }),
    ev({ host: 'msb1', provider: 'codex', account: 'team', fact: 'ok', at: at(-1) }),
  ];
  const ask = () => brainFor({ role: 'implement', host: 'msb1', candidates: [TERRA('team')], nowMs: NOW }, facts({ events }), policy);
  expect(ask().ok).toBe(true);
  events.push(ev({ host: 'msb1', provider: 'codex', account: 'team', fact: 'signin', signedIn: false, at: at(-1) }));
  const signedOut = ask();
  expect(signedOut.ok).toBe(false);
  expect(signedOut.skipped[0]?.why).toContain('codex account sign-in on msb1 unknown or not signed in');
});

test('a fresh named codex success on a remote host is account-specific login evidence', () => {
  const events = [ev({ host: 'msb1', provider: 'codex', fact: 'signin', signedIn: true }),
    ev({ host: 'msb1', provider: 'codex', account: 'team', fact: 'ok', at: at(-1) })];
  const result = brainFor({ role: 'implement', host: 'msb1', candidates: [TERRA('team'), TERRA('third')], nowMs: NOW }, facts({ events }), policy);
  expect(result.ok && result.id).toBe('terra-team');
  expect(result.skipped).toEqual([{ id: 'terra-third', why: 'codex account sign-in on msb1 unknown or not signed in' }]);
  const stale = brainFor({ role: 'implement', host: 'msb1', candidates: [TERRA('team')], nowMs: NOW + (policy.staleAfterMin + 1) * 60_000 }, facts({ events }), policy);
  expect(stale.ok).toBe(false);
});
