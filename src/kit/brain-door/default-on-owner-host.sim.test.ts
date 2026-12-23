// DEFAULT-ACCOUNT-ON-OWNER-HOST scene, with the shipped policy: the first codex account's window reopened (12-23 06:52) and the brain
// door offered it to servers first; its login is not there, so seven minutes of reviews ended with no verdict, and at HQ the refusal
// closed the two other accounts as well.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { _resetCodexRotationPinForTesting, _setCodexAccountOutboundSenderForTesting, inspectCodexRotation, resolveCodexAccountForRun } from '../../oauth/codex-account-store.js';
import { codexOwnerMirrorAuthPath } from '../../oauth/codex-owner-mirror.js';
import { saveTokens } from '../../oauth/store.js';
import { writeQuotaSignal } from '../../budget/codex-reset-credit-state.js';
import { planOwnerCodexMirrorCandidates, planPodAccounts, planPodProvider } from '../../task-orchestrator/surfaces/pod-account-broker.js';
import { setUserConfigOverlay } from '../../user-config.js';
import { codexPoolLogin } from '../../worker/fleet-pool-cli-body.js';
import { codexAccountRefusal, codexOwnerOnlyRefusal } from '../resource-facts/codex-account-refusal.js';
import { resetLlmDecisionCache } from '../resource-facts/llm-decide.js';
import { livePick } from '../resource-facts/llm-pick.js';
import { recordLlmPolicyEvent } from '../../resource-ledger/resource-ledger.js';
import { setOverride } from '../resource-facts/llm-override.js';
import { classifyBrainError } from './door.js';
import { BrainDoor, liveDoorIo } from './live.js';
import { loadBrainDoorPolicy } from './index.js';
import { applyCodexCliHome, applyMissionCodexHome, liveCodexHomePorts } from '../../agent-mission/codex-cli-home.js';

const OWNER = 'hq-host', SERVER = 'far-server', HOUR = 3_600_000;
const KEYS = ['ELANOUS_STATE_DIR', 'RESOURCE_FACTS_LEDGER', 'LLM_ACCOUNT_POLICY_PACK', 'ELANOUS_CODEX_ACCOUNT', 'CODEX_HOME', 'ELANOUS_LLM_MODE', 'ELANOUS_RUN_ID', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH'] as const;
const saved: Record<string, string | undefined> = {};
let dir = '', configDir: string | undefined;
beforeEach(() => {
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  dir = mkdtempSync(join(tmpdir(), 'default-on-owner-')); configDir = getElanousConfigDirOverride(); setElanousConfigDir(dir);
  process.env.ELANOUS_STATE_DIR = dir; process.env.RESOURCE_FACTS_LEDGER = join(dir, 'ledger.jsonl'); process.env.ELANOUS_LLM_MODE = 'real';
  _setCodexAccountOutboundSenderForTesting(() => true); _resetCodexRotationPinForTesting(); resetLlmDecisionCache();
  here(OWNER); logins({ default: 0, team: 75, third: 70 });
});
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  if (configDir === undefined) resetElanousConfigDir(); else setElanousConfigDir(configDir);
  setUserConfigOverlay(null); _setCodexAccountOutboundSenderForTesting(null); _resetCodexRotationPinForTesting(); resetLlmDecisionCache();
  rmSync(dir, { recursive: true, force: true });
});
/** this machine is `name`; the codex logins belong to OWNER */
const here = (name: string): void => { setUserConfigOverlay(config => ({ ...config, llm: { ...config.llm, codexTokenOwnerHost: OWNER }, hq: { ...config.hq, hostName: name } }) as never); };
/** three logins of this machine, each with the used % of its week */
function logins(used: Record<string, number>): void {
  for (const [name, percent] of Object.entries(used)) {
    const home = join(dir, name); mkdirSync(home, { recursive: true });
    saveTokens(name === 'default' ? 'openai-codex' : `openai-codex:${name}`, { accessToken: `a-${name}`, refreshToken: 'r', expiresAt: Date.now() + HOUR, tokenType: 'Bearer' }, { mirrorCodex: false, codexHome: home }, join(dir, 'auth.json'));
    writeQuotaSignal(undefined, percent, home);
  }
  mkdirSync(join(dir, 'status'), { recursive: true });
  writeFileSync(join(dir, 'status', 'llm-usage.json'), JSON.stringify({ ts: Date.now(), accounts: Object.entries(used).map(([account, usedPercent]) => ({ provider: 'codex', account, status: 'ok', usedPercent, resetsAt: Date.now() + 100 * HOUR })) }));
}
const unnamed = (run?: string): string => { if (run) process.env.ELANOUS_RUN_ID = run; else delete process.env.ELANOUS_RUN_ID; return resolveCodexAccountForRun(process.env).name; };
const terra = (host: string) => {
  const door = new BrainDoor({ ...liveDoorIo(dir), card: undefined });
  return door.ask({ role: 'review', host, candidates: [...door.candidatesFor('goal-authoring'), ...door.candidatesFor('implement')].filter(c => c.id.startsWith('terra-')) });
};

test('the door: the owner host is offered the empty account, a server only an account whose login it can have', () => {
  const atOwner = terra(OWNER), away = terra(SERVER);
  const id = (c: typeof atOwner) => c.ok ? c.id : c.refused;
  expect(id(atOwner)).toBe('terra-default');
  expect(['terra-team', 'terra-third']).toContain(id(away));
  expect(away.skipped.find(s => s.id === 'terra-default')?.why).toContain('stays on its owner host');
  expect(livePick({ use: 'review', provider: 'openai-codex', account: 'default', host: SERVER }).why).toContain('stays on its owner host');
});

test('no copy: a server and a Pod get no default, and a server that still holds an old copy refuses it by name', () => {
  expect(codexOwnerOnlyRefusal('default', SERVER)).toContain('stays on its owner host');
  expect(codexOwnerOnlyRefusal('team', SERVER)).toBeNull();
  expect(planPodAccounts([{ name: 'default', storeKey: 'openai-codex', home: 'x', usedPercent: 0, reached: undefined }, { name: 'team', storeKey: 'openai-codex:team', home: 'y', usedPercent: 10, reached: undefined }]).usable).toEqual(['team']);
  expect(codexPoolLogin(SERVER).ownAllowed).toBe(false);
  expect(codexPoolLogin(OWNER).ownAllowed).toBe(true);
  here(SERVER);
  // the mirror otherwise lies under the runner's HOME, where a real login can be
  process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1'; process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = join(dir, 'mirror', 'auth.json');
  const file = codexOwnerMirrorAuthPath(); expect(file.startsWith(dir)).toBe(true); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, '{"version":1,"providers":{}}');
  process.env.ELANOUS_CODEX_ACCOUNT = 'default';
  expect(() => resolveCodexAccountForRun(process.env)).toThrow('stays on its owner host');
});

test('the relay at the owner host: a run that names nobody mostly takes the account with the most room, and leaves it at 85 %', () => {
  const picks = Array.from({ length: 60 }, (_, i) => unnamed(`conversation-${i}`));
  expect(picks.filter(p => p === 'default').length).toBeGreaterThan(picks.length / 2);
  expect(unnamed()).toBe('default');
  logins({ default: 85, team: 75, third: 70 });
  expect(Array.from({ length: 60 }, (_, i) => unnamed(`later-${i}`))).not.toContain('default');
  expect(unnamed()).not.toBe('default');
  expect(inspectCodexRotation(process.env).accountThresholds!.map(t => [t.name, t.thresholdPercent])).toEqual([['default', 85], ['team', 95], ['third', 95]]);
});

test('banned again: unnamed runs go back to the other accounts, they are not refused', () => {
  setOverride({ by: 'OP', scope: 'openai-codex:default', action: 'skip', why: 'its credits fell by 20,401 today' } as never, process.env.RESOURCE_FACTS_LEDGER);
  expect(codexAccountRefusal('default')).toContain('20,401');
  expect(Array.from({ length: 30 }, (_, i) => unnamed(`banned-${i}`))).not.toContain('default');
  expect(unnamed()).not.toBe('default');
});

test('one refused account holds itself, not the vendor: the others keep working', () => {
  const door = new BrainDoor({ ...liveDoorIo(dir), card: undefined });
  door.report({ candidate: { id: 'openai-codex:gpt', provider: 'codex' }, result: { ok: false, error: 'Codex account refused: default — override by OP («its credits fell by 20,401 today»)' }, consumer: 'llm.turn' });
  expect(door.holdNow(OWNER, 'codex', 'default')).toContain('policy');
  expect(door.holdNow(OWNER, 'codex', 'team')).toBeNull();
  const next = terra(OWNER);
  expect(next.ok ? next.id : next.refused).not.toBe('terra-default');
  expect(next.ok).toBe(true);
});

test('a process of an older build still writes the refusal without its account: only the named one is held, and the others need no success to come back', () => {
  // the rows of 12-23 07:20 to 08:59: team stayed closed for hours because nothing could succeed on a closed account
  const row = (minutesAgo: number, extra: object) => JSON.stringify({ event: 'brain-observed', at: new Date(Date.now() - minutesAgo * 60_000).toISOString(), by: 'brain-door', host: OWNER, provider: 'codex', consumer: 'llm.turn', ...extra });
  const refusal = { fact: 'fail', class: 'policy', error: 'Codex account refused: default — override by OP' };
  const ledger = liveDoorIo(dir).ledgerPath; mkdirSync(join(ledger, '..'), { recursive: true });
  writeFileSync(ledger, `${[row(9, { account: 'team', fact: 'ok' }), row(6, refusal), row(3, refusal), row(1, { account: 'third', fact: 'ok' })].join('\n')}\n`);
  const door = new BrainDoor({ ...liveDoorIo(dir), card: undefined });
  expect(door.holdNow(OWNER, 'codex', 'default')).toContain('policy');
  for (const free of ['team', 'third']) expect(door.holdNow(OWNER, 'codex', free)).toBeNull();
  // the same refusal under the account that was asked for
  writeFileSync(ledger, `${row(1, { ...refusal, account: 'team' })}\n`);
  const asked = new BrainDoor({ ...liveDoorIo(dir), card: undefined });
  expect(asked.holdNow(OWNER, 'codex', 'default')).toContain('policy');
  expect(asked.holdNow(OWNER, 'codex', 'team')).toBeNull();
  // a failure that names nobody still counts for the vendor
  writeFileSync(ledger, `${row(1, { ...refusal, error: 'this plan may not use the model' })}\n`);
  expect(new BrainDoor({ ...liveDoorIo(dir), card: undefined }).holdNow(OWNER, 'codex', 'team')).toContain('policy');
});

test('a number in the sentence is not an error code; the same number in the place of a code is', () => {
  const policy = loadBrainDoorPolicy().policy!, cls = (text: string) => classifyBrainError(text, policy, new Date()).class;
  for (const text of ['its credits fell by 20,401 today', 'the review of #50401 left 401 lines', 'stopped after 500 files and 429 tokens', 'spent 4.503 of 503 credits'])
    expect([text, cls(text)]).toEqual([text, 'unknown']);
  for (const text of ['HTTP 401', '401 Unauthorized', 'API Error: 401 {"type":"error"}', 'unexpected status 401: gone', 'request failed (403)', '{"code":401}'])
    expect([text, cls(text)]).toEqual([text, 'auth']);
  for (const text of ['HTTP 503', 'openrouter 429', 'status=529', 'statusCode: 500']) expect([text, cls(text)]).toEqual([text, 'overload']);
});

test('no copy through the paid fallback either: with every subscription full, the balance of default opens no Pod and no remote parent', () => {
  const full = (name: string) => ({ name, storeKey: `openai-codex:${name}`, home: name, usedPercent: 100, reached: true });
  const all = [{ ...full('default'), creditBalance: 3_999, hasCredits: true }, full('team')], paid = { creditsAllowed: true, creditReserve: 2_000, creditAccounts: ['default'] };
  expect(planPodAccounts(all, paid).usable).toEqual([]);
  expect(planOwnerCodexMirrorCandidates(all, { accountOrder: [], ...paid })).toEqual([]);
  for (const step of [{ creditsAllowed: true }, { codexCreditsStep: true }])
    expect(planPodProvider({ codexCandidates: all, grokSubscription: false, grokApiKey: false, grokApiKeyOptIn: false, ...paid, creditsAllowed: false, ...step }).provider).toBeNull();
});

test('a refusal that names another account than the one asked for holds the named one', () => {
  const door = new BrainDoor({ ...liveDoorIo(dir), card: undefined });
  door.report({ candidate: { id: 'terra-team', provider: 'codex', account: 'team' }, result: { ok: false, error: 'Codex account refused: default — override by OP' }, consumer: 'llm.turn' });
  expect(door.holdNow(OWNER, 'codex', 'default')).toContain('policy');
  expect(door.holdNow(OWNER, 'codex', 'team')).toBeNull();
});

test('a mission at the owner host runs on the logins themselves, past an expired mirror a test push left there', () => {
  const free = 'team', login = join(dir, '.codex-new'), mirror = join(dir, '.elanous', 'remote-parent-credentials', 'cli-mirror');
  for (const home of [login, join(mirror, 'codex-accounts', free)]) { mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'auth.json'), '{"auth_mode":"chatgpt","tokens":{"access_token":"x","refresh_token":""}}'); }
  writeFileSync(join(mirror, 'auth.json'), JSON.stringify({ version: 1, providers: { 'openai-codex': { source: 'mirror' }, [`openai-codex:${free}`]: { codexHome: join(mirror, 'codex-accounts', free), tokens: { accessToken: 'x', expiresAt: Date.now() - HOUR } } } }));
  const ports = { ...liveCodexHomePorts(dir), accounts: () => [{ account: free, homes: [login], credits: false }] };
  expect(applyMissionCodexHome({}, { HOME: dir }, { doorChosen: true }, ports)).toMatchObject({ account: free, home: login });
  expect(applyMissionCodexHome({}, { HOME: dir }, {}, ports)).toMatchObject({ account: free, home: login });
  expect(applyCodexCliHome({}, { HOME: dir, ELANOUS_CODEX_ACCOUNT: free }, ports)).toMatchObject({ account: free, home: login });
  expect(() => applyMissionCodexHome({}, { HOME: dir }, { doorChosen: true }, { ...ports, owner: () => false })).toThrow('not signed in');
});

test('with paid credits denied, the first account is used while it has room, and past the lines nobody runs: its balance is not touched', () => {
  setOverride({ by: 'OP', scope: 'openai-codex:default', action: 'credits_deny', why: 'no paid credits' } as never, process.env.RESOURCE_FACTS_LEDGER);
  // the guardian's levels say the account has room; without them a denied account is not used at all
  const measured = (levels: Record<string, string>): void => { const at = new Date().toISOString(); recordLlmPolicyEvent({ event: 'llm-state', at, by: 'GUARDIAN', revision: null, phase: 'normal', phaseSince: at,
    levels: Object.fromEntries(Object.entries(levels).map(([name, level]) => [`openai-codex:${name}`, { level, since: at }])) } as never, process.env.RESOURCE_FACTS_LEDGER!); resetLlmDecisionCache(); };
  expect(unnamed()).not.toBe('default');
  measured({ default: 'L0', team: 'L0', third: 'L0' });
  expect(unnamed()).toBe('default');
  expect(Array.from({ length: 30 }, (_, i) => unnamed(`paid-${i}`))).toContain('default');
  logins({ default: 86, team: 96, third: 97 });
  for (const run of [undefined, 'full-1', 'full-2']) expect(() => unnamed(run)).toThrow('Codex account refused: default');
  logins({ default: 100, team: 100, third: 100 }); measured({ default: 'L3', team: 'L3', third: 'L3' });
  expect(() => unnamed('spent')).toThrow('Codex account refused: default');
  process.env.ELANOUS_CODEX_ACCOUNT = 'default';
  expect(() => unnamed()).toThrow('Codex account refused: default');
  expect(terra(OWNER).ok).toBe(false);
});

test('past every line a run that names nobody stops, also where the policy allows the balance of default', () => {
  logins({ default: 86, team: 96, third: 97 });
  for (const run of [undefined, 'over-1', 'over-2']) expect(() => unnamed(run)).toThrow('Codex account refused: default');
});

test('LOGIN-NAMED-BY-WHO-MAY-USE-IT: a review placed on a server thinks with a pool account when only the host-wide sign-in is known', () => {
  const door = new BrainDoor({ ...liveDoorIo(dir), card: undefined });
  door.signin(SERVER, 'codex', true, 'probe');
  const at = (host: string) => { const c = door.forHostRoute(host, 'terra', door.status({ host })); return c.ok ? c.account : c.refused; };
  expect(['team', 'third'] as readonly (string | null)[]).toContain(at(SERVER));
  // 12-23 minih: one old refusal had given `default` a row of its own, and that row hid the host-wide sign-in
  door.report({ host: SERVER, candidate: { id: 'terra-default', provider: 'codex', account: 'default' }, result: { ok: true }, consumer: 'sim' });
  expect(['team', 'third'] as readonly (string | null)[]).toContain(at(SERVER));
  // the owner host still thinks with `default`
  door.signin(OWNER, 'codex', true, 'probe');
  expect(at(OWNER)).toBe('default');
});

test('LOGIN-NAMED-BY-WHO-MAY-USE-IT: both pool accounts failed once on the server — held while the hold lasts, picked again after it', () => {
  let now = Date.now();
  const door = new BrainDoor({ ...liveDoorIo(dir), card: undefined, now: () => now });
  door.signin(SERVER, 'codex', true, 'probe');
  const at = () => door.forHostRoute(SERVER, 'terra', door.status({ host: SERVER }));
  for (const account of ['team', 'third']) door.report({ host: SERVER, candidate: { id: `terra-${account}`, provider: 'codex', account }, result: { ok: false, error: '429 rate limit' }, consumer: 'sim' });
  const held = at();
  expect(held.ok).toBe(false);
  expect(door.status({ host: SERVER }).filter(r => r.provider === 'codex' && r.factAccount === r.account && r.account !== '*').map(r => r.account).sort()).toEqual(['team', 'third']);
  now += 12 * HOUR;
  const again = at();
  expect(['team', 'third'] as readonly (string | null)[]).toContain(again.ok ? again.account : again.refused);
  // a login the host is known not to have stays out
  door.signin(SERVER, 'codex', false, 'probe', 'team');
  door.signin(SERVER, 'codex', false, 'probe', 'third');
  expect(at().ok).toBe(false);
});
