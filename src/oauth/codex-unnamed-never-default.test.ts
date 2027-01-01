// CODEX-UNNAMED-NEVER-DEFAULT: a launch that names no codex account never lands on `default` on a fleet host that knows another one,
// also when the ban list cannot be read. 12-22: a union body on a borrowed host and six hand tabs started from it.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyCodexCliHome, type LiveCodexHomePorts } from '../agent-mission/codex-cli-home.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { workerScript } from '../orchestration/backends.js';
import { codexWrite } from '../plugins/maker/plugin-maker.js';
import { codexAccountRefusal, orderWithoutDefault, unnamedDefaultRefusalOf } from '../kit/resource-facts/codex-account-refusal.js';
import { CODEX_LEASE_REMOTE_DIR } from '../secret/codex-cli-mirror.js';
import { ownerAccountOrder, recoverOwnerCodexAuthLive } from '../tui-client/next-auth-owner-recovery.js';
import { writeAvailabilityState, writeQuotaSignal } from '../budget/codex-reset-credit-state.js';
import { setUserConfigOverlay } from '../user-config.js';
import { saveTokens } from './store.js';
import { withCodexAccountOverride } from './codex-account-override.js';
import { _resetCodexRotationPinForTesting, _setCodexAccountOutboundSenderForTesting, _setRotationConfigReaderForTesting, inspectCodexRotation, resolveCodexAccountForRun, rotatedCodexChild } from './codex-account-store.js';
import { codexOwnerMirrorAuthPath } from './codex-owner-mirror.js';

let dir = '', savedConfig: string | undefined;
const KEYS = ['LLM_ACCOUNT_POLICY_PACK', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_LLM_MODE', 'ELANOUS_CODEX_ACCOUNT', 'CODEX_HOME', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH', 'ELANOUS_RUN_ID'] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  dir = mkdtempSync(join(tmpdir(), 'codex-unnamed-')); savedConfig = getElanousConfigDirOverride();
  setElanousConfigDir(dir);
  process.env.ELANOUS_STATE_DIR = dir; process.env.ELANOUS_LLM_MODE = 'real';
  process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'absent.yaml'); process.env.RESOURCE_FACTS_LEDGER = join(dir, 'ledger.jsonl');
  _setCodexAccountOutboundSenderForTesting(() => true); // no alert leaves a test
  _setRotationConfigReaderForTesting(() => ({ llm: {} }) as never); _resetCodexRotationPinForTesting();
});
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  if (savedConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(savedConfig); _setRotationConfigReaderForTesting(null); _setCodexAccountOutboundSenderForTesting(null); _resetCodexRotationPinForTesting();
  rmSync(dir, { recursive: true, force: true });
});

/** A desk worker is started only from a home that holds a login. */
function signedIn(home: string): void {
  mkdirSync(join(dir, home), { recursive: true }); writeFileSync(join(dir, home, 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
}
const HOUR = 3_600_000;
const jwt = (o: object): string => `h.${Buffer.from(JSON.stringify(o)).toString('base64url')}.s`;
/** the login snapshot a fleet host borrows */
function mirror(rows: Record<string, number>): void {
  const file = codexOwnerMirrorAuthPath(); mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 1, providers: Object.fromEntries(Object.entries(rows).map(([name, ttl]) => {
    const id = `synthetic-${name}`, exp = Math.floor((Date.now() + ttl) / 1000);
    const access = jwt({ exp, 'https://api.openai.com/auth': { chatgpt_account_id: id } });
    return [name === 'default' ? 'openai-codex' : `openai-codex:${name}`, { authMode: 'chatgpt', source: 'mirror', accountUuid: id, chatGPT: { accountId: id }, codexHome: join(dir, `home-${name}`),
      tokens: { accessToken: access, refreshToken: '', refresh_token: '', expiresAt: exp * 1000, tokenType: 'Bearer' } }];
  })) }), { mode: 0o600 });
}
const run = () => resolveCodexAccountForRun(process.env).name;

test('fleet host: an unnamed run takes the named account, and is refused when that one cannot run', () => {
  mirror({ default: HOUR, team: HOUR });
  expect(run()).toBe('team');
  mirror({ default: HOUR, team: -HOUR });
  expect(run).toThrow('nobody named an account and none of team can run now');
  expect(() => rotatedCodexChild(process.env)).toThrow('nobody named an account');
});

test('a refused run is not pinned to default: it runs once the named account is back', () => {
  process.env.ELANOUS_RUN_ID = 'synthetic-run';
  mirror({ default: HOUR, team: -HOUR });
  expect(run).toThrow('nobody named an account');
  mirror({ default: HOUR, team: HOUR });
  expect(run()).toBe('team');
});

test('fleet host: naming default is still a choice (a ban or an unread HQ decision is judged elsewhere)', () => {
  expect(unnamedDefaultRefusalOf({ account: 'default', name: 'default', fleet: true, others: ['team'] })).toBeNull();
});

test('one login of your own, or no fleet: the run stays on it', () => {
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ version: 1, providers: { 'openai-codex': { authMode: 'chatgpt', tokens: { accessToken: 'x', refreshToken: 'y', expiresAt: Date.now() + HOUR, tokenType: 'Bearer' } } } }));
  expect(run()).toBe('default');
  expect(unnamedDefaultRefusalOf({ account: 'default', fleet: true, others: [] })).toBeNull();
  expect(unnamedDefaultRefusalOf({ account: 'default', fleet: false, others: ['work'] })).toBeNull();
});

test('the ban list cannot be read: an unnamed run still never falls to default, and a login named by its folder is kept', () => {
  // no policy pack and an empty ledger here (see beforeEach): nothing on this host says «default is banned»
  expect(codexAccountRefusal('default')).toBeNull();
  mirror({ default: HOUR, team: -HOUR });
  expect(run).toThrow('nobody named an account');
  expect(withCodexAccountOverride('default', run)).toBe('default');
});

test('a CODEX_HOME is the account that owns it: third\'s folder runs third, never default', () => {
  mirror({ default: HOUR, team: HOUR, third: HOUR });
  const home = join(dir, 'home-third'); mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'auth.json'), '{}');
  process.env.CODEX_HOME = home;
  expect(run()).toBe('third');
  expect(rotatedCodexChild(process.env)).toEqual({ env: { CODEX_HOME: home }, account: 'third' });
  // a hand's own home links to the login: the same owner, and the hand keeps its folder
  const hand = join(dir, 'hand'); mkdirSync(hand); symlinkSync(join(home, 'auth.json'), join(hand, 'auth.json'));
  process.env.CODEX_HOME = hand;
  expect(rotatedCodexChild(process.env)).toEqual({ env: { CODEX_HOME: hand }, account: 'third' });
  expect(inspectCodexRotation(process.env).explicit).toBe(true);
});

test('a folder whose login is dead or used up names nobody: the run rotates to another account, never to default', () => {
  const home = join(dir, 'home-third'); mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'auth.json'), '{}');
  process.env.CODEX_HOME = home;
  mirror({ default: HOUR, team: HOUR, third: -HOUR });
  expect(run()).toBe('team');
  expect(rotatedCodexChild(process.env)).toEqual({ env: { CODEX_HOME: join(dir, 'home-team') }, account: 'team' });
  mirror({ default: HOUR, team: HOUR, third: HOUR });
  writeQuotaSignal(undefined, 100, home); writeQuotaSignal(undefined, 1, join(dir, 'home-team'));
  expect(run()).toBe('team');
  // named by a person or a script: it binds, whatever its state
  expect(withCodexAccountOverride('third', run)).toBe('third');
  mirror({ default: HOUR, team: -HOUR, third: -HOUR });
  expect(run).toThrow('nobody named an account');
});

test('the owner host whose only login is default runs it, and a run that began there ends there', () => {
  delete process.env.LLM_ACCOUNT_POLICY_PACK; // the shipped policy declares team and third
  process.env.ELANOUS_RUN_ID = 'synthetic-run'; process.env.CODEX_HOME = join(dir, '.codex');
  setUserConfigOverlay((config) => ({ ...config, llm: { ...config.llm, codexTokenOwnerHost: hostname() }, hq: { ...config.hq, hostName: hostname() } }) as never);
  const store = join(dir, 'auth.json'), team = join(dir, 't');
  const login = (key: string, home?: string) => saveTokens(key, { accessToken: `a-${key}`, refreshToken: 'r', expiresAt: Date.now() + HOUR, tokenType: 'Bearer' }, { mirrorCodex: false, ...(home ? { codexHome: home } : {}) }, store);
  try {
    login('openai-codex');
    expect(run()).toBe('default');
    mkdirSync(team); login('openai-codex:team', team);
    expect(run()).toBe('default');
    process.env.ELANOUS_RUN_ID = 'synthetic-run-2';
    expect(run()).toBe('team');
  } finally { setUserConfigOverlay(null); }
});

test('a CODEX_HOME nobody owns, and the shared default\'s folder, name nobody: rotation first, refusal only at default', () => {
  const nobody = join(dir, 'unknown-folder');
  mirror({ default: HOUR, team: HOUR });
  process.env.CODEX_HOME = nobody;
  expect(rotatedCodexChild(process.env)).toEqual({ env: { CODEX_HOME: join(dir, 'home-team') }, account: 'team' });
  mirror({ default: HOUR, team: -HOUR });
  for (const home of [nobody, join(dir, 'codex-accounts', 'third'), join(dir, 'cli-mirror', 'codex-default'), join(dir, 'home-default'), dirname(codexOwnerMirrorAuthPath())]) {
    process.env.CODEX_HOME = home;
    expect(run).toThrow('nobody named an account');
  }
  expect(withCodexAccountOverride('default', run)).toBe('default');
});

test('a named account without a login on this host is refused instead of running as default', () => {
  mirror({ default: HOUR, team: HOUR });
  process.env.ELANOUS_CODEX_ACCOUNT = 'third';
  expect(run).toThrow('third was named but its login is not on this host');
});

test('an account the policy declares counts even with no login of it here: both roads refuse default', () => {
  delete process.env.LLM_ACCOUNT_POLICY_PACK; // the shipped policy declares team and third
  mirror({ default: HOUR });
  expect(run).toThrow('nobody named an account and none of team');
  const row = (account: string) => ({ provider: 'openai-codex', account, id: `openai-codex:${account}`, routable: true, level: 'L0', skip: { value: false, winner: null }, credits: { value: false, winner: null } });
  const decision = { revision: 'r', accounts: [row('team'), row('default')], route: { 'openai-codex': ['team', 'default'] }, stateAt: 'x', stateStale: false } as never;
  // the owner host: no managed mirror, and only default's auth.json can be read
  const home = join(dir, 'owner');
  const ports = (fleet: boolean, readable: string[]): LiveCodexHomePorts => ({ decision: () => decision, refusal: { hqUnread: () => false, mayBill: () => false, elsewhere: () => null }, fleet: () => fleet, pace: () => ({}), home: () => home,
    accounts: () => [{ account: 'team', homes: [join(home, 'team')] }, { account: 'default', homes: [join(home, 'default')] }], hasLogin: (h) => readable.includes(h) });
  const only = [join(home, 'default')];
  expect(() => applyCodexCliHome({}, {}, ports(true, only))).toThrow('Codex launch refused');
  expect(applyCodexCliHome({}, { ELANOUS_CODEX_ACCOUNT: 'default' }, ports(true, only)).account).toBe('default');
  expect(applyCodexCliHome({}, {}, ports(true, [...only, join(home, 'team')])).account).toBe('team');
  expect(applyCodexCliHome({}, {}, ports(false, only)).account).toBe('default'); // no fleet: your own login
});

test('every account is used up and a reset is available: the refusal says to try again', () => {
  const store = join(dir, 'auth.json');
  const homes = { default: join(dir, 'd'), team: join(dir, 't') };
  mirror({}); // a fleet host
  for (const [name, home] of Object.entries(homes)) {
    mkdirSync(home, { recursive: true });
    saveTokens(name === 'default' ? 'openai-codex' : `openai-codex:${name}`, { accessToken: `a-${name}`, refreshToken: 'r', expiresAt: Date.now() + HOUR, tokenType: 'Bearer' }, { mirrorCodex: false, codexHome: home }, store);
    writeQuotaSignal(undefined, 100, home); writeAvailabilityState(1, home);
  }
  expect(() => resolveCodexAccountForRun(process.env, { storePath: store })).toThrow('try again shortly');
  writeQuotaSignal(undefined, 1, homes.team);
  expect(resolveCodexAccountForRun(process.env, { storePath: store }).name).toBe('team');
});

test('the order without default never becomes «no limit»', () => {
  expect(orderWithoutDefault(['default', 'team'], ['team', 'third'])).toEqual(['team']);
  expect(orderWithoutDefault(['default'], ['third'])).toEqual(['third']);
  expect(orderWithoutDefault(undefined, ['team'])).toEqual(['team']);
});

test('the TUI recovery of an expired named login: default is no fallback on a fleet host', () => {
  expect(ownerAccountOrder(['default', 'team'], ['third'], true)).toEqual(['team', 'third']);
  expect(ownerAccountOrder(undefined, ['work'])).toEqual(['work', 'default']);
});

test('the live TUI recovery on the owner host does not move an expired named login to default', async () => {
  const jwtFor = (name: string) => jwt({ exp: Math.floor((Date.now() + HOUR) / 1000), 'https://api.openai.com/auth': { chatgpt_account_id: `synthetic-${name}` } });
  setUserConfigOverlay((config) => ({ ...config, llm: { ...config.llm, codexTokenOwnerHost: hostname() }, hq: { ...config.hq, hostName: hostname() } }) as never);
  try {
    writeFileSync(join(dir, 'auth.json'), JSON.stringify({ version: 1, providers: {
      'openai-codex': { authMode: 'chatgpt', codexHome: join(dir, 'd'), tokens: { accessToken: jwtFor('default'), refreshToken: 'r', expiresAt: Date.now() + HOUR, tokenType: 'Bearer' } },
      'openai-codex:team': { authMode: 'chatgpt', tokens: { accessToken: '', refreshToken: '', expiresAt: 0, tokenType: 'Bearer' } },
    } }));
    expect(await recoverOwnerCodexAuthLive('openai-codex:team')).toMatchObject({ ok: false });
  } finally { setUserConfigOverlay(null); }
});

test('codex CLI child: with the named mirror expired, an unnamed launch is refused and never answers default', () => {
  const row = (account: string) => ({ provider: 'openai-codex', account, id: `openai-codex:${account}`, routable: true, level: 'L0', skip: { value: false, winner: null }, credits: { value: false, winner: null } });
  const decision = { revision: 'r', accounts: [row('team'), row('default')], route: { 'openai-codex': ['team', 'default'] }, stateAt: 'x', stateStale: false } as never;
  const home = join(dir, 'h'), managed = join(home, CODEX_LEASE_REMOTE_DIR);
  const write = (teamTtl: number): void => {
    const providers: Record<string, unknown> = {};
    for (const [name, at, ttl] of [['openai-codex', 'codex-default', HOUR], ['openai-codex:team', 'codex-accounts/team', teamTtl]] as const) {
      const accessToken = `synthetic-${name}`; mkdirSync(join(managed, at), { recursive: true });
      writeFileSync(join(managed, at, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: accessToken } }));
      providers[name] = { source: 'mirror', codexHome: join(managed, at), tokens: { accessToken, refreshToken: '', expiresAt: Date.now() + ttl } };
    }
    writeFileSync(join(managed, 'auth.json'), JSON.stringify({ version: 1, providers }));
  };
  const ports: LiveCodexHomePorts = { decision: () => decision, refusal: { hqUnread: () => false, mayBill: () => false }, accounts: () => [], pace: () => ({}), home: () => home, hasLogin: () => false };
  write(HOUR);
  expect(applyCodexCliHome({}, {}, ports).account).toBe('team');
  write(-HOUR);
  const env: Record<string, string | undefined> = {};
  expect(() => applyCodexCliHome(env, {}, ports)).toThrow('Codex CLI mirror expired');
  expect(env).toEqual({});
  expect(applyCodexCliHome({}, { ELANOUS_CODEX_ACCOUNT: 'default' }, ports).account).toBe('default');
});

test('a codex started for a desk answer or a plugin gets the chosen account\'s folder, never whatever ~/.codex holds', async () => {
  const cli = join(dir, 'stand-in'), seen = join(dir, 'seen');
  writeFileSync(cli, `#!/bin/sh\necho "$CODEX_HOME" >> '${seen}'\n`); chmodSync(cli, 0o755);
  const job = { id: 'w', prompt: 'question', worker: { id: 'w', kind: 'codex', role: 'desk' } } as unknown as Parameters<typeof workerScript>[0];
  const desk = () => readFileSync(workerScript(job, join(dir, 'desk'), process.env).script, 'utf8');
  mirror({ default: HOUR, team: HOUR });
  await codexWrite(dir, 'write', cli);
  expect(readFileSync(seen, 'utf8').trim()).toBe(join(dir, 'home-team'));
  signedIn('home-team');
  expect(desk()).toContain(`export CODEX_HOME='${join(dir, 'home-team')}'`);
  mirror({ default: HOUR, team: -HOUR }); // only default is left: nobody named it
  await expect(codexWrite(dir, 'write', cli)).rejects.toThrow('nobody named an account');
  expect(desk).toThrow('nobody named an account');
  expect(readFileSync(seen, 'utf8').trim().split('\n')).toHaveLength(1); // the refused one never started
});

test('an ordinary computer (no fleet, no account in Elanous, only the CLI\'s own login) starts codex as before', async () => {
  delete process.env.LLM_ACCOUNT_POLICY_PACK; // what ships to a customer
  const cli = join(dir, 'stand-in'), seen = join(dir, 'seen');
  writeFileSync(cli, `#!/bin/sh\necho "home=$CODEX_HOME" >> '${seen}'\n`); chmodSync(cli, 0o755);
  const own = join(homedir(), '.codex'); // where the CLI looks by itself
  await codexWrite(dir, 'write', cli);
  process.env.CODEX_HOME = join(dir, 'moved'); // a customer who keeps it elsewhere
  await codexWrite(dir, 'write', cli);
  expect(readFileSync(seen, 'utf8')).toBe(`home=${own}\nhome=${join(dir, 'moved')}\n`);
  const job = { id: 'w', prompt: 'question', worker: { id: 'w', kind: 'codex', role: 'desk' } } as unknown as Parameters<typeof workerScript>[0];
  signedIn('moved');
  expect(readFileSync(workerScript(job, join(dir, 'desk'), process.env).script, 'utf8')).toContain(`export CODEX_HOME='${join(dir, 'moved')}'`);
});
