// GUARDIAN-BRAIN-ROUTER — the pure door (brainFor · holdOf · classifyBrainError) over literal facts. Expectations are literals,
// not the product's own constants (OP rule 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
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
    const events = [ev({ host: 'aws2', provider: 'claude', fact: 'fail', class: 'quota', error: err, resetAt: cls.resetAt })];
    const r = brainFor({ role: 'elan', host: 'gcp3', candidates: [CLAUDE, GROK], nowMs: NOW }, facts({ events }), policy);
    expect(r.ok && r.id).toBe('grok');
    expect(r.skipped[0]!.why).toContain('quota on the account');
    const after = brainFor({ role: 'elan', host: 'gcp3', candidates: [CLAUDE, GROK], nowMs: Date.parse('2026-12-09T05:00:00Z') }, facts({ events }), policy);
    expect(after.ok && after.id).toBe('claude-acp');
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
    const pace = { 'codex:team': { state: 'even' as const, endMs: NOW + 5 * 86_400_000 }, 'codex:third': { state: 'cold' as const, endMs: NOW + 20 * 3_600_000 } };
    const r = brainFor({ role: 'implement', host: 'gcp3', candidates: [TERRA('default'), TERRA('team'), TERRA('third')], nowMs: NOW }, facts({ usage, pace }), policy);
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
    const events = [ev({ host: 'gcp3', provider: 'codex', account: 'team', fact: 'fail', class: 'overload', at: at(-1) })];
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
    const r = brainFor({ role: 'implement', host: 'aws8', candidates: [ghost, AGY, TERRA('team')], nowMs: NOW }, facts(), policy);
    expect(r.ok && r.id).toBe('terra-team');
    expect(r.skipped).toEqual([{ id: 'ghost', why: '«ghost» names no route' }, { id: 'gemini-acp', why: 'sign-in on aws8 unknown — never measured there' }]);
  });
  test('two hot windows of one model: the slower one is spent, not the one that resets a minute earlier', () => {
    const pace = { 'codex:team': { state: 'hot' as const, endMs: NOW + 60_000, ratio: 1.5 }, 'codex:third': { state: 'hot' as const, endMs: NOW, ratio: 1.6 } };
    const r = brainFor({ role: 'implement', host: 'gcp3', candidates: [TERRA('third'), TERRA('team'), GROK], nowMs: NOW }, facts({ pace: { ...pace, 'grok:default': { state: 'even', endMs: NOW, ratio: 0.9 } } }), policy);
    expect(r.ok && r.id).toBe('grok');   // over pace goes after the others
    const codexOnly = brainFor({ role: 'implement', host: 'gcp3', candidates: [TERRA('third'), TERRA('team')], nowMs: NOW }, facts({ pace }), policy);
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
});
