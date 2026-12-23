// SIM — HQ-POLICY-REACH: 12-22 a ban set at HQ at 06:18 never reached the remote hosts; their empty ledgers read as «no ban» and paid
// credits left for hours. HQ now sends its overrides; a host that has not heard lately keeps the bans and spends nothing paid.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loginBan } from '../brain-door/claude-logins.js';
import { codexAccountRefusal } from './codex-account-refusal.js';
import { loadLlmAccountPack } from './llm-accounts.js';
import { decideLlmAccounts, latestState, readLlmPolicyEvents, resetLlmDecisionCache } from './llm-decide.js';
import { clearOverride, setOverride } from './llm-override.js';
import { bansOf, lateHosts, liveReachPorts, overrideUnread, policyBundle, pushPolicyReach, reachScript, readReachedPolicy, readReachRecord, watchPolicyReach, type ReachPorts } from './policy-reach.js';
import type { LlmOverrideSet } from '../../resource-ledger/llm-policy-events.js';

const T0 = Date.parse('2026-12-22T06:18:00Z');
const MIN = 60_000; // 출처: 내부 문서 `OP-PHASE` §5 (one minute in ms · unit)
const VALID = 60;
const ovr = (id: string, scope: string, action: string, until = '2026-12-22T09:00:00.000Z', extra: Partial<LlmOverrideSet> = {}): LlmOverrideSet =>
  ({ event: 'llm-override', op: 'set', at: new Date(T0).toISOString(), by: 'OP', id, scope, action: action as never, why: '유료 소모', until, ...extra });
const BANS = [ovr('b1', 'openai-codex:default', 'skip'), ovr('b2', 'claude:bbbb2222', 'skip'), ovr('d1', 'openai-codex:third', 'demote'), ovr('l1', 'land-decide', 'land-mode:inline')];

let root = ''; const saved: Record<string, string | undefined> = {};
const KEYS = ['RESOURCE_FACTS_LEDGER', 'LLM_ACCOUNT_POLICY_PACK'] as const;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'policy-reach-'));
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.RESOURCE_FACTS_LEDGER = join(root, 'host', 'ledger.jsonl'); delete process.env.LLM_ACCOUNT_POLICY_PACK;
  mkdirSync(join(root, 'host')); resetLlmDecisionCache();
});
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } resetLlmDecisionCache(); rmSync(root, { recursive: true, force: true }); });

const file = () => join(root, 'host', 'hq-policy.json');
/** The real remote script against a real directory: what HQ's ssh would run on the host. */
const deliver = (script: string) => { const r = spawnSync('sh', ['-c', script], { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 }; };
const send = (nowMs: number, active: readonly LlmOverrideSet[] = BANS) => deliver(reachScript(policyBundle(active, nowMs, VALID), join(root, 'host')));
/** May this codex account run on a host that borrows HQ's logins? */
const refusal = (account: string, nowMs: number): string | null => {
  const read = readLlmPolicyEvents(nowMs);
  const d = decideLlmAccounts({ loaded: loadLlmAccountPack(), state: latestState(read.events), events: read.events, now: new Date(nowMs) });
  return codexAccountRefusal(account, { decision: () => d, mayBill: a => a === 'default', hqUnread: () => read.hqStateUnavailable !== false && read.hqPolicy !== 'fresh' }, d);
};
const claude = (nowMs: number, login = 'bbbb2222') => loginBan('claude', login, nowMs);


test('a new spot spends nothing paid before it hears from HQ; subscriptions run', () => {
  expect(readReachedPolicy(T0).status).toBe('none');
  expect(refusal('default', T0)).toContain('has not read HQ');
  expect(refusal('team', T0)).toBeNull();
});

test('a ban set at HQ holds on the host, for a codex account and for a Claude login, and landing overrides stay at HQ', () => {
  expect(send(T0).stdout).toStartWith(`policy-reach=${T0}:`);
  expect(statSync(file()).mode & 0o777).toBe(0o600);
  expect(readReachedPolicy(T0).overrides.map(o => o.id)).toEqual(['b1', 'b2', 'd1']);
  expect(refusal('default', T0 + MIN)).toContain('override by OP');
  expect(claude(T0 + MIN)).toContain('banned by OP');
  expect(claude(T0 + MIN, 'aaaa1111')).toBeNull();
});

test('a clear written on the host does not lift HQ\'s ban; HQ clearing it does', () => {
  setOverride({ by: 'OP', scope: 'openai-codex:team', action: 'skip', why: 'own', until: '2026-12-22T09:00:00Z', now: new Date(T0) });
  writeFileSync(process.env.RESOURCE_FACTS_LEDGER!, `${readFileSync(process.env.RESOURCE_FACTS_LEDGER!, 'utf8')}${JSON.stringify({ event: 'llm-override', op: 'clear', at: new Date(T0 + MIN).toISOString(), by: 'OP', id: 'b1', why: 'x' })}\n`);
  resetLlmDecisionCache(); send(T0);
  expect(refusal('default', T0 + 2 * MIN)).toContain('override by OP');
  expect(refusal('team', T0 + 2 * MIN)).toContain('override by OP');   // the host's own row still counts
  send(T0 + 3 * MIN, BANS.slice(1));
  expect(refusal('default', T0 + 4 * MIN) ?? '').not.toContain('override by OP');
});

test('HQ pauses while the spots are fine: nothing stops, and paid use stays off once the word is old', () => {
  send(T0, [BANS[1]!, BANS[2]!]);
  // a restart or a release: the last word is still good
  for (const m of [10, 30, VALID]) for (const a of ['default', 'team', 'third']) expect(refusal(a, T0 + m * MIN)).toBeNull();
  // HQ is still silent: work on subscriptions goes on, only the account that can bill credits waits
  const late = T0 + (VALID + 30) * MIN;
  expect(readReachedPolicy(late).status).toBe('stale');
  expect(['team', 'third'].map(a => refusal(a, late))).toEqual([null, null]);
  expect(refusal('default', late)).toContain('has not read HQ');
  expect(readReachedPolicy(late).overrides.map(o => o.id)).toEqual(['b2']);   // the ranking hint is dropped, the ban is not
});

test('a ban outlives its own end while HQ is silent, also for a subscription; a new word from HQ ends it', () => {
  send(T0, [ovr('s1', 'openai-codex:team', 'skip'), BANS[1]!]);
  const after = Date.parse('2026-12-23T00:00:00Z');   // both ended at 09:00
  expect(refusal('team', after)).toContain('override by OP');
  expect(claude(after)).toContain('banned by OP');
  send(after, []);
  expect(refusal('team', after + MIN)).toBeNull();
  expect(claude(after + MIN)).toBeNull();
});

test('a late, damaged or foreign-writable file never becomes «no ban»', () => {
  send(T0); send(T0 + 5 * MIN);
  expect(send(T0 + 2 * MIN, []).stdout).toStartWith(`policy-reach=${T0 + 5 * MIN}:`);   // an older word does not replace a newer one
  expect(refusal('default', T0 + 6 * MIN)).toContain('override by OP');
  const damage = (path: string) => writeFileSync(path, readFileSync(path, 'utf8').replace('openai-codex:', 'openai-codeX:'));
  damage(file());
  expect(readReachedPolicy(T0 + 6 * MIN)).toMatchObject({ status: 'fresh', revision: T0 + 5 * MIN });
  expect(refusal('default', T0 + 6 * MIN)).toContain('override by OP');
  // a ban that arrived a moment ago is in both copies: damage right after it does not bring back the word before it
  send(T0 + 7 * MIN, [...BANS, ovr('b3', 'openai-codex:team', 'skip')]); damage(file());
  expect(refusal('team', T0 + 8 * MIN)).toContain('override by OP');
  // the next send, also an older one, repairs the copy
  send(T0 + 5 * MIN); expect(readFileSync(file(), 'utf8')).toBe(readFileSync(`${file()}.prev`, 'utf8'));
  chmodSync(file(), 0o666);
  expect(readReachedPolicy(T0 + 8 * MIN)).toMatchObject({ status: 'fresh', revision: T0 + 7 * MIN });
  send(T0 + 5 * MIN); for (const f of [file(), `${file()}.prev`]) expect(statSync(f).mode & 0o777).toBe(0o600);
  damage(file()); damage(`${file()}.prev`);
  expect(readReachedPolicy(T0 + 8 * MIN).status).toBe('unread');
  expect(claude(T0 + 8 * MIN, 'aaaa1111')).toContain('cannot be read');
  expect(refusal('default', T0 + 8 * MIN)).toContain('has not read HQ');
});

test('the very first word is damaged: its ban still holds', () => {
  send(T0); writeFileSync(file(), '{');
  expect(refusal('default', T0 + MIN)).toContain('override by OP');
});

test('two sends at once: the older one, slow between its look and its write, does not undo the newer one', async () => {
  const dir = join(root, 'host');
  const old = reachScript(policyBundle([], T0, VALID), dir);
  const slow = old.replace("for q, v in ((p", "open(p + '.looked', 'w').close(); import time; time.sleep(1.5)\nfor q, v in ((p");
  expect(slow).not.toBe(old);
  const first = spawn('sh', ['-c', slow], { stdio: 'ignore' });
  const ended = new Promise(r => first.on('close', r));
  while (!existsSync(`${file()}.looked`)) await Bun.sleep(20);
  send(T0 + 1); await ended;
  expect(readReachedPolicy(T0 + MIN)).toMatchObject({ status: 'fresh', revision: T0 + 1 });
  expect(refusal('default', T0 + MIN)).toContain('override by OP');
});

test('the host answers the same revision with other content: the ban has not arrived', async () => {
  send(T0, []);   // another send of the same millisecond came first
  const r = await pushPolicyReach({ root, validMin: VALID, timeoutMs: 1000, now: () => T0, active: () => BANS, hosts: () => ['spot-a'],
    ssh: async (_h, script) => deliver(script.replace('~/.elanous/resource-facts', join(root, 'host'))) });
  expect(r.hosts['spot-a']!.error).toContain('other content under revision');
  expect(lateHosts(r, 5, T0 + 6 * MIN)).toEqual(['spot-a']);
});

test('in the operating universe of a source checkout only the installed-build check stops a send', () => {
  const home = join(root, 'home'); mkdirSync(home);
  const runner = join(root, 'runner.ts');
  writeFileSync(runner, `import { liveReachPorts } from ${JSON.stringify(join(import.meta.dir, 'policy-reach.ts'))};
const why = (p: object) => ('refused' in p ? p.refused : 'sends');
console.log(JSON.stringify([why(liveReachPorts()), why(liveReachPorts(() => true))]));`);
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, ELANOUS_STATE_DIR: join(home, '.elanous') };
  const r = spawnSync(process.execPath, [runner], { cwd: join(import.meta.dir, '../../..'), env, encoding: 'utf8', timeout: 30_000 });
  const [checkout, installed] = JSON.parse(r.stdout.trim().split('\n').at(-1) || JSON.stringify([r.stderr])) as string[];
  expect(checkout).toBe('only the installed build sends');
  expect(['sends', 'this host is not HQ']).toContain(installed!);   // every check before it was passed
});

test('the host cannot read its own ledger: HQ\'s fresh word is the whole ban list, an old one closes Claude', () => {
  send(T0); mkdirSync(process.env.RESOURCE_FACTS_LEDGER!);
  expect(claude(T0 + MIN)).toContain('banned by OP');
  expect(claude(T0 + MIN, 'aaaa1111')).toBeNull();
  resetLlmDecisionCache();
  expect(claude(T0 + (VALID + 30) * MIN, 'aaaa1111')).toContain('cannot be read');
});

test('HQ writes down who holds the ban, and names the host it has not reached once', async () => {
  let clock = T0; const down = new Set(['spot-b']);
  const ports = (active: readonly LlmOverrideSet[]): ReachPorts => ({ root, validMin: VALID, timeoutMs: 1000, now: () => clock, active: () => active, hosts: () => ['spot-a', 'spot-b'],
    ssh: async (host, script) => down.has(host) ? { status: 255, stdout: '', stderr: 'Connection timed out', startMs: 0, endMs: 0 } : deliver(script.replace('~/.elanous/resource-facts', join(root, host))) });
  await pushPolicyReach(ports(BANS));
  const sent: Record<string, string> = {}; const told: string[] = [];
  const watch = () => watchPolicyReach({ record: readReachRecord(root), alertMin: 5, now: new Date(clock), sent, mark: (k, v) => { sent[k] = v; }, alert: b => { told.push(b); return true; } });
  watch(); expect(told).toEqual([]);
  clock += 6 * MIN; await pushPolicyReach(ports(BANS)); watch(); watch();
  expect(told).toHaveLength(1); expect(told[0]).toContain('spot-b(Connection timed out)'); expect(told[0]).not.toContain('spot-a');
  down.clear(); clock += MIN; await pushPolicyReach(ports(BANS));
  expect(lateHosts(readReachRecord(root), 5, clock)).toEqual([]);
  expect(existsSync(join(root, 'spot-b', 'hq-policy.json'))).toBe(true);
  // a changed ranking hint is not a new ban; a new ban starts the clock again
  expect(bansOf(policyBundle(BANS.slice(0, 2), clock, VALID))).toBe(bansOf(policyBundle(BANS, clock, VALID)));
});

test('an override nobody reads says so; a source checkout never sends', () => {
  const providers = { 'openai-codex': { accounts: { default: {}, team: {} } } };
  for (const [scope, action] of [['*', 'credits_deny'], ['openai-codex:team', 'skip'], ['openai-codex:team:credits', 'credits_deny'], ['claude:bbbb2222', 'skip']]) expect(overrideUnread(scope!, action!, providers)).toBeNull();
  for (const [scope, action] of [['claude', 'skip'], ['claude:third', 'skip'], ['claude:bbbb2222', 'demote'], ['openai-codex:nobody', 'skip'], ['agy:default', 'skip']]) expect(overrideUnread(scope!, action!, providers)).toBeString();
  delete process.env.RESOURCE_FACTS_LEDGER;
  expect(liveReachPorts(() => false)).toHaveProperty('refused');
  expect(clearOverride({ by: 'OP', id: 'none', why: 'x' })).toHaveProperty('error');
});
