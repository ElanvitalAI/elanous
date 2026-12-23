// SIM — BRAIN-LOGIN-BAN: a Claude account with paid extra usage on was kept out only by «100 % used», so its weekly reset would have
// opened it again (12-22 → 12-25). A ban names the account itself; the door, the review pool and the probe all read it.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetLlmDecisionCache } from '../resource-facts/llm-decide.js';
import { setOverride } from '../resource-facts/llm-override.js';
import { liveClaudeAccounts } from '../review-mix/claude-fuel.js';
import { loadReviewMixPolicy, pickClaudeAccount } from '../review-mix/index.js';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { claudeLoginId, loginBan } from './claude-logins.js';
import { brainFor, type DoorFacts } from './door.js';
import { cellKey, foldBrainFacts, UNREAD_LOGIN } from './ledger.js';
import { validResourceObservationEvent } from '../../resource-ledger/resource-observation.js';
import { BrainDoor, catalogCandidate } from './live.js';
import { loadBrainDoorPolicy } from './policy.js';
import { probeHere, type ProbePorts } from './probe.js';

const policy = loadBrainDoorPolicy().policy!;
const NOW = Date.parse('2026-12-26T00:00:00Z');   // after the reset: the window is empty again
let root = '', saved: string | undefined;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'login-ban-')); saved = process.env.RESOURCE_FACTS_LEDGER; process.env.RESOURCE_FACTS_LEDGER = join(root, 'ledger.jsonl'); resetLlmDecisionCache(); });
afterEach(() => { if (saved === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = saved; resetLlmDecisionCache(); rmSync(root, { recursive: true, force: true }); });
const ban = (login: string) => { const r = setOverride({ by: 'OP', scope: `claude:${login}`, action: 'skip', why: 'paid extra usage is on', until: '2027-01-05T00:00:00Z', now: new Date('2026-12-22T06:00:00Z') }); expect('error' in r).toBe(false); };

test('the door keeps a banned account out after its window reset, on every host signed in to it; the other account answers', () => {
  ban('bbbb2222');
  const login = (id: string, account: string) => ({ provider: 'claude', login: id, account, observedAtMs: NOW, windows: [{ pool: 'all models', window: 'week' as const, usedPercent: 1, resetsAt: NOW + 6 * 86_400_000 }] });
  const facts: DoorFacts = { usage: [], caps: {}, defaultCapPct: 95, pace: {}, curvePolicy: null, usageHost: 'hq', logins: [login('aaaa1111', 'default'), login('bbbb2222', 'third')],
    loginBan: (p, l) => loginBan(p, l, NOW),
    book: foldBrainFacts([['hq', 'aaaa1111'], ['mac', 'bbbb2222']].map(([host, id]) => ({ fact: 'signin', at: '2026-12-25T23:59:00.000Z', host, provider: 'claude', signedIn: true, login: id })) as never) };
  const ask = (host: string, f = facts, role = 'implement') => brainFor({ role, host, nowMs: NOW, candidates: [catalogCandidate(policy, 'claude-acp')!] }, f, policy);
  expect(ask('hq').ok).toBe(true);
  expect(ask('mac').skipped[0]?.why).toContain('claude:bbbb2222 banned by OP');
  const { logins: _l, ...unmeasured } = facts;
  expect(ask('mac', unmeasured, 'review').skipped[0]?.why).toContain('banned by OP');
});

test('the review pool uses a home until its account is banned, then neither picks it nor sends it a probe turn', () => {
  const home = join(root, 'third');
  mkdirSync(home); writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'fixture-account' } }));
  const id = claudeLoginId({ home, isDefault: false })!;
  const hands = loadClaudeHandsPolicy(), later = NOW + hands.fuel.sampleMaxAgeMin * 60_000 + 1;
  const identity = { email: 'someone@example.invalid', orgId: 'fixture-org' };
  let probes = 0;
  const window = { status: 'allowed', used: 0.1, resetsAt: NOW + 6 * 86_400_000 };
  const accounts = (now: number) => liveClaudeAccounts({ stateRoot: root, door: null, identity: () => identity,
    probe: (account) => { probes++; return { account, at: now, overage: false, windows: { five_hour: window, seven_day: window } } as never; } }, loadReviewMixPolicy(), hands, now, [{ account: 'third', home, isDefault: false, loggedIn: true, identity }]);
  const pick = (now: number) => pickClaudeAccount({ accounts: accounts(now), fuel: hands.fuel, maxAgeMin: hands.fuel.sampleMaxAgeMin, now }).account;
  expect(pick(NOW)).toBe('third');
  expect(probes).toBe(1);
  ban(id); resetLlmDecisionCache();
  expect(accounts(later)[0]!.unavailableReason).toContain('banned by OP');
  expect(pick(later)).toBeNull();
  expect(probes).toBe(1); // its sample is old by now, and still nobody asks it
});

test('not known is refused: a list that cannot be read, and a login nobody can name while an account is banned', () => {
  const rows = [{ scope: 'claude:bbbb2222', by: 'OP', until: '2027-01-05T00:00:00.000Z', why: 'paid extra usage is on' }];
  expect(loginBan('claude', 'aaaa1111', NOW, () => rows)).toBeNull();
  expect(loginBan('claude', 'bbbb2222', NOW, () => rows)).toContain('banned by OP');
  expect(loginBan('claude', null, NOW, () => rows)).toContain('nobody knows which account');
  expect(loginBan('claude', null, NOW, () => [])).toBeNull(); // nothing is banned: an ordinary computer goes on
  expect(loginBan('claude', 'aaaa1111', NOW, () => { throw new Error('ledger unreadable'); })).toContain('cannot be read');
  // the real reader: the ledger is there and is not a file
  expect(loginBan('claude', 'aaaa1111', NOW)).toBeNull();
  mkdirSync(process.env.RESOURCE_FACTS_LEDGER!); resetLlmDecisionCache();
  expect(loginBan('claude', 'aaaa1111', NOW)).toContain('cannot be read');
  // the other brains do not wait for it
  expect(loginBan('codex', null, NOW)).toBeNull();
});

test('the door refuses a host whose Claude login was never read, only while an account is banned', () => {
  const facts: DoorFacts = { usage: [], caps: {}, defaultCapPct: 95, pace: {}, curvePolicy: null, usageHost: 'hq', loginBan: (p, l) => loginBan(p, l, NOW),
    book: foldBrainFacts([{ fact: 'signin', at: '2026-12-25T23:59:00.000Z', host: 'mac', provider: 'claude', signedIn: true }] as never) };
  const ask = () => brainFor({ role: 'review', host: 'mac', nowMs: NOW, candidates: [catalogCandidate(policy, 'claude-acp')!] }, facts, policy);
  expect(ask().skipped.map(x => x.why).join()).not.toContain('nobody knows');
  ban('bbbb2222'); resetLlmDecisionCache();
  expect(ask().skipped[0]?.why).toContain('nobody knows which account');
});

test('both probes ask a login nobody can name only while no account is banned', async () => {
  // the door's own probe (probe.ts)
  let turns = 0;
  const probe = async (n: number, login: string | null) => {
    const ledgerPath = join(root, `door-${n}.jsonl`);
    const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [], append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
    const ports: ProbePorts = { detect: async () => [{ provider: 'claude', available: true, agent: { cli: 'claude', loggedIn: true } }], ping: async () => { turns++; return null; },
      pingModel: () => 'claude:synthetic', claudeAccounts: () => [{ account: 'default', loggedIn: true, login }] };
    return (await probeHere(door, policy, 'mac', ports, { ping: true, nowMs: NOW }))[0]!;
  };
  // the review pool's probe (claude-fuel.ts): signed in, and the file with the account is not there
  const identity = { email: 'someone@example.invalid', orgId: 'fixture-org' };
  let polls = 0;
  const pool = (n: number) => liveClaudeAccounts({ stateRoot: join(root, `pool-${n}`), door: null, identity: () => identity, probe: () => { polls++; return null; } }, loadReviewMixPolicy(), loadClaudeHandsPolicy(), NOW,
    [{ account: 'third', home: join(root, 'no-such-home'), isDefault: false, loggedIn: true, identity }])[0]!;
  expect((await probe(1, null)).ping).toBe('ok'); pool(1);
  expect([turns, polls]).toEqual([1, 1]);
  ban('bbbb2222'); resetLlmDecisionCache();
  expect(await probe(2, null)).toMatchObject({ ping: 'skipped', detail: 'account banned — no turn sent' });
  expect((await probe(3, 'bbbb2222')).ping).toBe('skipped');
  expect(pool(2).unavailableReason).toContain('nobody knows which account');
  expect([turns, polls]).toEqual([1, 1]);
  expect((await probe(4, 'aaaa1111')).ping).toBe('ok'); // the other account goes on
});

test('the account read before does not go on answering for a login that can no longer be read', async () => {
  ban('bbbb2222');
  const ledgerPath = join(root, 'door.jsonl');
  const rows = () => readFileSync(ledgerPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const measured = { provider: 'claude', login: 'aaaa1111', account: 'default', observedAtMs: NOW, windows: [{ pool: 'all models', window: 'week' as const, usedPercent: 1, resetsAt: NOW + 6 * 86_400_000 }] };
  const door = new BrainDoor({ ledgerPath, now: () => NOW, gradeSteps: () => [], append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
    buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
  const probe = (accounts: NonNullable<ProbePorts['claudeAccounts']>) => probeHere(door, policy, 'mac', { detect: async () => [{ provider: 'claude', available: true, agent: { cli: 'claude', loggedIn: true } }],
    ping: async () => null, pingModel: () => null, claudeAccounts: accounts }, { ping: false, nowMs: NOW });
  const refusal = (logins: DoorFacts['logins'], account?: string) => brainFor({ role: 'implement', host: 'mac', nowMs: NOW, candidates: [{ ...catalogCandidate(policy, 'claude-acp')!, ...(account ? { accounts: [account] } : {}) }] }, { usage: [], caps: {}, defaultCapPct: 95, pace: {}, curvePolicy: null,
    usageHost: 'mac', loginBan: (p, l) => loginBan(p, l, NOW), ...(logins ? { logins } : {}), book: foldBrainFacts(rows()) }, policy).skipped[0]?.why;
  const known = () => [{ account: 'default', loggedIn: true, login: 'aaaa1111' }, { account: 'second', loggedIn: true, login: 'cccc3333' }];
  const other = { ...measured, login: 'cccc3333', account: 'second' };
  await probe(known);
  expect(refusal([measured])).toBeUndefined();
  expect(refusal([measured, other], 'second')).toBeUndefined();
  for (const unread of [() => [{ account: 'default', loggedIn: true, login: null }, { account: 'second', loggedIn: true, login: null }], () => { throw new Error('unreadable'); }, () => []]) {
    await probe(unread);
    expect(refusal([measured])).toContain('nobody knows which account');   // neither the older row nor the older snapshot
    expect(refusal(undefined)).toContain('nobody knows which account');
    expect(refusal([measured, other], 'second')).toContain('nobody knows which account'); // an account with its own home neither
    await probe(known);
    expect(refusal([measured])).toBeUndefined();
    expect(refusal([measured, other], 'second')).toBeUndefined();
  }
  // only one is missing from the list: that one is unread, the other is known
  await probe(() => known().slice(1));
  expect(refusal([measured])).toContain('nobody knows which account');
  expect(refusal([measured, other], 'second')).toBeUndefined();
  await probe(() => known().slice(0, 1));
  expect(refusal([measured])).toBeUndefined();
  expect(refusal([measured, other], 'second')).toContain('nobody knows which account');
  // its last turn was refused, so «signed in» may not be written: the old account goes all the same, and the refusal stays
  door.report({ host: 'mac', consumer: 'sim', candidate: { id: 'claude-acp', provider: 'claude' }, result: { ok: false, error: 'Claude Code is not signed in on this machine. To use it, run `claude` in a terminal and use /login, then try again.' } });
  const star = () => foldBrainFacts(rows()).get(cellKey('mac', 'claude', '*'))!;
  expect(star()).toMatchObject({ login: 'aaaa1111', loginRefusedAt: expect.any(String) });
  await probe(() => [{ account: 'default', loggedIn: true, login: null }]);
  expect(star()).toMatchObject({ login: UNREAD_LOGIN, loginRefusedAt: expect.any(String), signin: { signedIn: false } });
  expect(refusal([measured])).toBeString();
  expect(rows().every(validResourceObservationEvent)).toBe(true);   // an older build reads these rows too
});
