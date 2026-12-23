// SIM — 12-22: (1) one codex account got 37 fleet runs in a row: the snapshot is minutes old and the runs just sent were not counted.
// (2) one Claude quota failure on another host, with no account name, held Claude everywhere although HQ's own login was measured at 52 %.
import { expect, test } from 'bun:test';
import { runningByAccount } from '../fleet-conductor/graph-nodes.js';
import { brainFor, holdsOf, type DoorFacts } from './door.js';
import { foldBrainFacts } from './ledger.js';
import { catalogCandidate, liveDoorIo } from './live.js';
import { loadBrainDoorPolicy } from './policy.js';

const policy = loadBrainDoorPolicy().policy!;
const NOW = Date.parse('2026-12-22T05:30:00Z');
const candidates = ['terra-team', 'terra-third'].map(id => catalogCandidate(policy, id)!);
const usage = (team: number, third: number) => [['team', team], ['third', third]].map(([account, usedPercent]) => ({ provider: 'codex', account, usedPercent, status: 'ok' })) as DoorFacts['usage'];
const pace = (team: number, third: number, state: 'hot' | 'even', thirdDays = 5) => Object.fromEntries([['team', team], ['third', third]].map(([a, ratio]) => [`codex:${a}`, { state, endMs: NOW + (a === 'third' ? thirdDays : 5) * 86_400_000, ratio: ratio as number }]));

function place(n: number, state: 'hot' | 'even', scale: number, thirdDays = 5): Record<string, number> {
  const batches: Parameters<typeof runningByAccount>[0][number][] = [];
  for (let i = 0; i < n; i++) {
    const facts: DoorFacts = { book: new Map(), caps: {}, defaultCapPct: 95, curvePolicy: null, usage: usage(51, 53), pace: pace(51 * scale, 53 * scale, state, thirdDays) };
    const r = brainFor({ role: 'prepare', host: 'h', nowMs: NOW, candidates, running: runningByAccount(batches) }, facts, policy);
    if (!r.ok) throw new Error(r.refused);
    batches.push({ state: 'placed', account: r.account!, brain: { route: r.id, payer: r.provider, model: null } } as unknown as Parameters<typeof runningByAccount>[0][number]);
  }
  return runningByAccount(batches);
}

test.each([['even', 0.01], ['hot', 0.03]] as const)('one snapshot, many batches (%s): the fuller account waits until the other caught up, then both share', (state, scale) => {
  expect(place(10, state, scale)).toEqual({ 'codex:team': 10 });
  const many = place(60, state, scale);
  expect(many['codex:team']! - many['codex:third']!).toBe(20);   // the 2-point gap at 0.1 a run, then one each
});
test('the window that resets first does not keep the runs once they have used up its lead', () => {
  // team resets two days before third: with nothing sent it goes first, and after 20 runs (51 % → 53 %) both take turns
  expect(place(1, 'even', 0.01, 7)).toEqual({ 'codex:team': 1 });
  expect(place(60, 'even', 0.01, 7)).toEqual({ 'codex:team': 40, 'codex:third': 20 });
  // third resets first and is the fuller one: it takes the first run only
  expect(place(1, 'even', 0.01, 3)).toEqual({ 'codex:third': 1 });
  const many = place(60, 'even', 0.01, 3);
  expect(many['codex:team']! - many['codex:third']!).toBe(20);
});
test('finished batches and batches without an account reserve nothing', () => {
  const brain = { route: 'r', payer: 'codex', model: null };
  expect(runningByAccount([{ state: 'done', account: 'team', brain }, { state: 'placed', account: null, brain }] as never)).toEqual({});
});

const RESET = '2026-12-25T00:00:00.000Z';
const quota = (resetAt: string) => foldBrainFacts([{ fact: 'fail', at: '2026-12-22T03:29:00.000Z', host: 'minim5', provider: 'claude', class: 'quota', error: 'limit', resetAt }] as never);
const login = (id: string, account: string, usedPercent: number, resetsAt: number) => ({ provider: 'claude', login: id, account, observedAtMs: NOW, windows: [{ pool: 'all models', window: 'week', usedPercent, resetsAt }] });
const facts: DoorFacts = { book: new Map(), caps: {}, defaultCapPct: 95, pace: {}, curvePolicy: null, usage: [], usageHost: 'hq',
  logins: [login('aaaa1111', 'default', 52, Date.parse('2026-12-27T00:00:00Z')), login('bbbb2222', 'third', 100, Date.parse(RESET))] };
test('a nameless quota failure belongs to the account whose window resets then: the other one stays free', () => {
  expect(holdsOf(quota(RESET), policy, 'hq', 'claude', '*', NOW, facts)).toEqual([]);
  expect(holdsOf(quota(RESET), policy, 'hq', 'claude', 'third', NOW, facts)).toHaveLength(1);
  // nothing measured ends then, or nobody knows who is signed in there: it still holds
  expect(holdsOf(quota('2026-12-24T00:00:00.000Z'), policy, 'hq', 'claude', '*', NOW, facts)).toHaveLength(1);
  expect(holdsOf(quota(RESET), policy, 'other', 'claude', '*', NOW, facts)).toHaveLength(1);
});

test('a quota failure that says which account it was stays with that account, whatever window its reset matches', () => {
  const named = foldBrainFacts([{ fact: 'fail', at: '2026-12-22T03:29:00.000Z', host: 'hq', provider: 'claude', account: 'second', class: 'quota', error: 'limit', resetAt: RESET }] as never);
  const two: DoorFacts = { ...facts, logins: [...facts.logins!, login('cccc3333', 'second', 52, Date.parse('2026-12-27T00:00:00Z'))] };
  expect(holdsOf(named, policy, 'hq', 'claude', 'second', NOW, two)).toHaveLength(1);
});

test('an overload that names no account holds this one too, also when its end matches another account\'s window', () => {
  const busy = foldBrainFacts([{ fact: 'fail', at: '2026-12-22T03:29:00.000Z', host: 'mac', provider: 'claude', class: 'overload', error: 'overloaded', resetAt: RESET }] as never);
  expect(holdsOf(busy, policy, 'hq', 'claude', 'default', NOW, facts).map(h => h.cls)).toEqual(['overload']);
});

test('Claude stops at its own line (80 %), and a full account never answers — not at the 95 % default', () => {
  const pack = process.env.LLM_ACCOUNT_POLICY_PACK;   // the test preload hides the shipped pack
  const caps = (() => { try { delete process.env.LLM_ACCOUNT_POLICY_PACK; return liveDoorIo().buildFacts(policy, NOW).caps; } finally { if (pack !== undefined) process.env.LLM_ACCOUNT_POLICY_PACK = pack; } })();
  expect(caps['claude:*']).toBe(80);
  const claude = catalogCandidate(policy, 'claude-acp')!;
  const ask = (usedPercent: number) => brainFor({ role: 'implement', host: 'hq', nowMs: NOW, candidates: [claude] },
    { ...facts, caps, book: foldBrainFacts([{ fact: 'signin', at: '2026-12-22T05:00:00.000Z', host: 'hq', provider: 'claude', signedIn: true, login: 'aaaa1111' }] as never),
      logins: [login('aaaa1111', 'default', usedPercent, Date.parse('2026-12-27T00:00:00Z'))] }, policy);
  expect(ask(79).ok).toBe(true);
  for (const used of [80, 94, 100]) expect(ask(used).ok).toBe(false);
});
