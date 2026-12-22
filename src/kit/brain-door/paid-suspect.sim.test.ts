// SIM — BRAIN-HOLD-REAL-ACCOUNT: the door judges the vendor account that would pay, not the name of the login.
// Real case (대표 12-22 11:30 confirmed): one Claude account at 100 % of its week, signed in on three hosts, went on answering — on paid
// extra credits nobody approved — while HQ's `default` (another account, 39 %) spoke for all of them.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordBrainObservation } from '../../resource-ledger/resource-ledger.js';
import { parseClaudeUsage } from '../../llm/acp-llm/backends.js';
import { llmUsageSnapshotFromReport, parseLlmUsageSnapshot } from '../../statusline/sources/llm-usage.js';
import { missionBrainFor, type MissionBodies } from '../fleet-conductor/mission-brain.js';
import { claudeLoginId, measureClaudeLogins } from './claude-logins.js';
import { BrainDoor, type DoorFacts, type DoorIo } from './index.js';
import type { LoginUsage } from './ledger.js';
import { probeHere } from './probe.js';

const root = mkdtempSync(join(tmpdir(), 'paid-suspect-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T = (hhmm: string, day = 22) => Date.parse(`2026-12-${day}T${hhmm}:00Z`);
const FULL = 'aaaaaaaa', ROOMY = 'bbbbbbbb';
const RESET = Date.parse('2026-12-25T00:00:00Z');
const login = (id: string, week: number, over: Partial<LoginUsage> = {}): LoginUsage => ({ provider: 'claude', login: id, account: id === ROOMY ? 'default' : 'third', observedAtMs: T('02:25'),
  windows: [{ pool: 'all models', window: 'week', usedPercent: week, resetsAt: RESET }, { pool: 'Fable', window: 'week', usedPercent: 0, resetsAt: RESET }], ...(week >= 100 ? { fullSinceMs: T('00:00') } : {}), ...over });
let n = 0;
function rig(o: { logins?: LoginUsage[]; usage?: DoorFacts['usage'] } = {}) {
  const ledger = join(root, `door-${n++}.jsonl`);
  const clock = { now: T('02:30') };
  const cards: string[] = [];
  const io: DoorIo = { ledgerPath: ledger, now: () => clock.now, gradeSteps: () => [], append: f => { recordBrainObservation(f, ledger); }, card: key => { cards.push(key); },
    buildFacts: () => ({ usage: o.usage ?? [], logins: o.logins ?? [login(ROOMY, 39), login(FULL, 100)], usageHost: 'hq', pace: {}, caps: {}, defaultCapPct: 95, curvePolicy: null, routerUses: {}, routerRoutes: {} }) };
  const door = new BrainDoor(io);
  const at = (ms: number, f: () => void) => { const was = clock.now; clock.now = ms; f(); clock.now = was; };
  const claude = (host: string) => door.ask({ role: 'implement', host, candidates: door.candidatesFor('implement').filter(c => c.provider === 'claude') });
  return { door, clock, cards, at, claude, ok: (host: string, account?: string) => door.report({ host, candidate: { id: 'claude-acp', provider: 'claude', ...(account ? { account } : {}) }, result: { ok: true }, consumer: 'sim' }) };
}
const why = (c: ReturnType<BrainDoor['ask']>) => c.skipped[0]?.why ?? '';

test('the real case: week at 100 % and it still answers → left out on every host of that account, one card, the other account untouched', () => {
  const r = rig();
  for (const h of ['hand-a', 'hand-b']) r.at(T('00:30'), () => r.door.signin(h, 'claude', true, 'sim', undefined, FULL));
  r.at(T('00:30'), () => r.door.signin('hq', 'claude', true, 'sim', undefined, ROOMY));
  r.at(T('01:46'), () => { r.ok('hand-a', 'default'); r.ok('hq'); });
  for (const h of ['hand-a', 'hand-b']) expect(why(r.claude(h))).toContain(`paid extra usage suspected: claude:${FULL} answered at 2026-12-22 01:46Z`);
  expect(r.claude('hq').ok).toBe(true);
  expect(r.door.alarmPaidSuspects()).toMatchObject([{ provider: 'claude', account: FULL, hosts: ['hand-a'] }]);
  expect(r.cards.filter(k => k !== 'brain-door-all-out')).toEqual([`brain-paid-suspect:claude:${FULL}`]);
});

test('full and silent is only «at its cap» · an answer from before it was full accuses nobody', () => {
  const r = rig();
  r.at(T('20:00', 21), () => { r.door.signin('hand-a', 'claude', true, 'sim', undefined, FULL); r.ok('hand-a'); });
  expect(why(r.claude('hand-a'))).toContain('100% used');
  expect(r.door.alarmPaidSuspects()).toEqual([]);
});

test('an account nobody measured, or measured too long ago, gets no work', () => {
  const r = rig({ logins: [login(ROOMY, 39, { observedAtMs: T('00:10') })] });
  r.door.signin('hq', 'claude', true, 'sim', undefined, ROOMY);
  r.door.signin('hand-a', 'claude', true, 'sim', undefined, 'cccccccc');
  r.door.signin('hand-b', 'claude', true, 'sim');
  expect(why(r.claude('hq'))).toContain('is not measured');
  expect(why(r.claude('hand-a'))).toBe('the claude account of hand-a (cccccccc) is not measured');
  expect(why(r.claude('hand-b'))).toBe('the claude account of hand-b is not measured');
});

test('a quota failure holds the account it hit, not another one with the same name · one answer does not lift it, measured room does', () => {
  const quota = (r: ReturnType<typeof rig>) => r.at(T('01:00'), () => r.door.report({ host: 'hand-a', candidate: { id: 'claude-acp', provider: 'claude' }, result: { ok: false, error: 'You have hit your usage limit · resets 2026-12-25T00:00:00Z' }, consumer: 'sim' }));
  const r = rig({ logins: [login(ROOMY, 39), login(FULL, 60, { observedAtMs: T('00:50') })] });
  r.at(T('00:30'), () => { r.door.signin('hand-a', 'claude', true, 'sim', undefined, FULL); r.door.signin('hq', 'claude', true, 'sim', undefined, ROOMY); });
  quota(r);
  r.at(T('01:30'), () => r.ok('hand-a'));
  expect(why(r.claude('hand-a'))).toContain('quota');
  expect(r.claude('hq').ok).toBe(true);
  const five = { pool: 'all models', window: 'five_hour', usedPercent: 10, resetsAt: null };
  const later = rig({ logins: [login(FULL, 60, { windows: [five, ...login(FULL, 60).windows] })] });
  later.at(T('00:30'), () => later.door.signin('hand-a', 'claude', true, 'sim', undefined, FULL));
  quota(later);
  expect(later.claude('hand-a').ok).toBe(true);
});

test('12-22 13:03: the full account of one Mac failed a probe → HQ\'s relay, on its own account with room, still answers for a spot host', () => {
  const r = rig({ logins: [login(ROOMY, 44), login(FULL, 100)] });
  r.at(T('00:30'), () => { r.door.signin('hq', 'claude', true, 'sim', undefined, ROOMY); r.door.signin('mac-a', 'claude', true, 'sim', undefined, FULL); });
  // the ledger row as written: no account on it, only the host
  r.at(T('01:29'), () => r.door.report({ host: 'mac-a', candidate: { id: 'probe:claude', provider: 'claude' }, result: { ok: false, error: 'Claude Code has reached its subscription limit until 2026-12-25T00:00:00.000Z.' }, consumer: 'brain-door.probe-hosts' }));
  const bodies: MissionBodies = { backends: [{ id: 'claude', provider: 'claude' }], hqHost: 'hq', probe: (h, a) => `${a} not installed on ${h}`, account: () => 'no mirror', relay: () => ({ url: 'http://hq:1' }) };
  expect(missionBrainFor(r.door, bodies, { host: 'spot-a', native: true, relay: true })).toMatchObject({ door: 'relay', agent: 'claude', relayUrl: 'http://hq:1' });
  expect(r.claude('mac-a').ok).toBe(false);
});

test('the same rule for a codex account by name — an answer that names no account accuses nobody', () => {
  const usage = [{ provider: 'codex', account: 'default', usedPercent: 100, resetsAt: RESET, status: 'ok', fullSinceMs: T('00:00') }, { provider: 'codex', account: 'team', usedPercent: 48, resetsAt: RESET, status: 'ok' }];
  const r = rig({ usage });
  const ok = (account?: string) => r.door.report({ host: 'hand-a', candidate: { id: 'terra', provider: 'codex', ...(account ? { account } : {}) }, result: { ok: true }, consumer: 'sim' });
  ok(); ok('team');
  expect(r.door.alarmPaidSuspects()).toEqual([]);
  ok('default');
  expect(r.door.alarmPaidSuspects()).toMatchObject([{ provider: 'codex', account: 'default' }]);
});

test('each login of the host is measured once by its account, not its name · re-read only when due · the mail and the id never leave', async () => {
  const home = join(root, 'home');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(home, 'third'), { recursive: true });
  const put = (p: string, id: string) => writeFileSync(p, JSON.stringify({ oauthAccount: { accountUuid: id, emailAddress: 'someone@example.com' } }));
  put(join(home, '.claude.json'), 'uuid-one'); put(join(home, 'third', '.claude.json'), 'uuid-two');
  const homes = [{ account: 'default', home, isDefault: true }, { account: 'third', home: join(home, 'third'), isDefault: false }, { account: 'again', home: join(home, 'third'), isDefault: false }];
  const reads: string[] = [];
  let left = 0;
  const ports = { homes: () => homes, id: (h: typeof homes[number]) => claudeLoginId(h, home),
    read: async (h: typeof homes[number]) => { reads.push(h.account); return [{ pool: 'all models', window: 'week' as const, remainingPct: h.isDefault ? 61 : left, resetAt: new Date(RESET).toISOString() }]; } };
  const first = await measureClaudeLogins([], 15, T('01:00'), ports);
  expect(reads).toEqual(['default', 'third']);
  expect(first.map(l => [l.account, l.fullSinceMs])).toEqual([['default', undefined], ['third', T('01:00')]]);
  expect(JSON.stringify(first)).not.toMatch(/uuid|example/);
  expect(await measureClaudeLogins(first, 15, T('01:10'), ports)).toEqual(first);
  expect(reads).toHaveLength(2);
  expect((await measureClaudeLogins(first, 15, T('01:20'), ports))[1]!.fullSinceMs).toBe(T('01:00'));
  left = 90;
  expect((await measureClaudeLogins(first, 15, T('01:40'), ports))[1]!.fullSinceMs).toBeUndefined();
  const snap = parseLlmUsageSnapshot(JSON.stringify({ ...llmUsageSnapshotFromReport({ rows: [], accountCounts: {} } as never, T('01:00')), logins: first }));
  expect(snap!.logins).toEqual(first);
});

test('the guardian probe sends no turn on a full account and names the login', async () => {
  const r = rig();
  const { policy } = r.door.policy();
  let pings = 0;
  const probe = (full: boolean) => probeHere(r.door, policy!, 'hand-a', { detect: async () => [{ provider: 'anthropic', available: true, agent: { cli: 'claude', loggedIn: true } }], ping: async () => { pings++; return null; },
    pingModel: () => 'claude:opus', claudeAccounts: () => [{ account: 'default', loggedIn: true, login: FULL }], full: async () => full }, { ping: true, nowMs: r.clock.now });
  expect(await probe(true)).toMatchObject([{ provider: 'claude', ping: 'skipped', login: FULL }]);
  expect(pings).toBe(0);
  await probe(false);
  expect(pings).toBe(1);
});

test('claude /usage as printed since 12-22: the session line and the resets behind «day 3 of 7» are read', () => {
  const text = 'Current session: 19% used · 2h 34m of 5h · resets Dec 22 at 1:50pm (Asia/Seoul)\nCurrent week (all models): 39% used · day 3 of 7 · resets Dec 27 at 9am (Asia/Seoul)\n';
  expect(parseClaudeUsage(text, new Date(T('02:00')))).toEqual([
    { pool: 'all models', window: 'five_hour', remainingPct: 81, resetAt: '2026-12-22T04:50:00.000Z' },
    { pool: 'all models', window: 'week', remainingPct: 61, resetAt: '2026-12-27T00:00:00.000Z' }]);
});
