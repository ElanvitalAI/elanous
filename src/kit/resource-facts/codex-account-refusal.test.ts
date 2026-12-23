// CODEX-PAID-REFUSE-UNREAD: a ban outranks a named account on every road, and a host that has not read HQ's decision never
// runs an account that may bill paid credits.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { applyCodexCliHome, applyMissionCodexHome, CODEX_PROVIDER_ID, pinCodexWorkerHome, type LiveCodexHomePorts } from '../../agent-mission/codex-cli-home.js';
import { resolveCodexAccountForRun, rotatedCodexChildEnv } from '../../oauth/codex-account-store.js';
import { pushFreshCodexMirrors } from '../credential-keeper/remote-mirror.js';
import { codexAccountRefusal } from './codex-account-refusal.js';
import { buildLoaded, resetLlmAccountPackCache } from './llm-accounts.js';
import { recordLlmPolicyEvent, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { decideLlmAccounts, resetLlmDecisionCache } from './llm-decide.js';
import { buildOverrideSet } from './llm-override.js';
import { llmAccountsViewYaml } from './llm-pack.js';

const PACK = join(import.meta.dir, '../../../graphs/policies/llm');
const loaded = buildLoaded({ packRaw: { present: true, raw: parse(llmAccountsViewYaml(PACK)), error: null }, overlayRaw: { present: false, raw: null, error: null }, packPath: 'fixture', overlayPath: 'fixture', at: 0, changedAtMs: 0 } as unknown as Parameters<typeof buildLoaded>[0]);
const accounts = loaded.pack!.providers[CODEX_PROVIDER_ID]!.accounts;
const names = loaded.pack!.providers[CODEX_PROVIDER_ID]!.order;
const paid = names.find(n => accounts[n]!.credits === true)!;
const free = names.find(n => accounts[n]!.credits === false)!;
const now = new Date();
const ban = (action: 'skip' | 'credits_deny' | 'credits_allow') => {
  const o = buildOverrideSet({ by: 'OP', scope: `${CODEX_PROVIDER_ID}:${paid}`, action, why: 'synthetic ban', now }, loaded.pack!.overrides.defaultHours, []);
  if ('error' in o) throw Error(o.error);
  return o.event;
};
// a remote host: no guardian state, its own ledger only
const decide = (...events: ReturnType<typeof ban>[]) => decideLlmAccounts({ loaded, state: null, events, now });
const facts = (hqUnread: boolean) => ({ hqUnread: () => hqUnread, mayBill: (a: string) => accounts[a]?.credits !== false });
const roots: string[] = [];
const host = (): { root: string; homes: Record<string, string> } => {
  const root = mkdtempSync(join(tmpdir(), 'codex-refuse-')); roots.push(root);
  const homes = Object.fromEntries(names.map(n => [n, join(root, `home-${n}`)]));
  for (const h of Object.values(homes)) { mkdirSync(h, { recursive: true }); writeFileSync(join(h, 'auth.json'), '{}'); }
  return { root, homes };
};
const ports = (h: ReturnType<typeof host>, decision: ReturnType<typeof decide>, hqUnread: boolean): LiveCodexHomePorts => ({
  decision: () => decision, refusal: facts(hqUnread), pace: () => ({}), home: () => h.root,
  accounts: () => names.map(n => ({ account: n, homes: [h.homes[n]!], credits: accounts[n]!.credits !== false })),
  hasLogin: p => Object.values(h.homes).includes(p),
});
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

test('HQ decision unread: only the account that may bill credits is refused', () => {
  const p = { ...facts(true), decision: () => decide() };
  expect(codexAccountRefusal(paid, p)).toContain('has not read HQ');
  expect(codexAccountRefusal(free, p)).toBeNull();
  // HQ's answer was read · or somebody allowed the credits on this very host
  expect(codexAccountRefusal(paid, { ...p, ...facts(false) })).toBeNull();
  expect(codexAccountRefusal(paid, { ...p, decision: () => decide(ban('credits_allow')) })).toBeNull();
});

test('credits_deny alone refuses the account while its subscription room is unknown', () => {
  expect(codexAccountRefusal(paid, { ...facts(false), decision: () => decide(ban('credits_deny')) })).toContain('synthetic ban');
});

test('codex CLI child: a named account does not outrank the ban, and the unread host moves to a free account', () => {
  const h = host();
  expect(() => applyCodexCliHome({ HOME: h.root }, { HOME: h.root, ELANOUS_CODEX_ACCOUNT: paid }, ports(h, decide(ban('skip')), false))).toThrow('synthetic ban');
  expect(() => applyCodexCliHome({ HOME: h.root }, { HOME: h.root, ELANOUS_CODEX_ACCOUNT: paid }, ports(h, decide(), true))).toThrow('has not read HQ');
  const env: Record<string, string | undefined> = { HOME: h.root };
  expect(applyCodexCliHome(env, { HOME: h.root }, ports(h, decide(), true)).account).not.toBe(paid);
  expect(env.CODEX_HOME).not.toBe(h.homes[paid]);
});

test('mission: a caller CODEX_HOME that is the banned login is refused', () => {
  const h = host();
  expect(() => applyMissionCodexHome({ HOME: h.root, CODEX_HOME: h.homes[paid] }, { HOME: h.root }, {}, ports(h, decide(ban('skip')), false))).toThrow('synthetic ban');
  expect(applyMissionCodexHome({ HOME: h.root, CODEX_HOME: h.homes[free] }, { HOME: h.root }, {}, ports(h, decide(ban('skip')), false))).toMatchObject({ source: 'caller-codex-home', account: free });
});

test('mission: a codex home that no declared account owns is refused before the start (CODEX-MISSION-NAMED)', () => {
  const h = host(), p = ports(h, decide(), false), other = join(h.root, 'somebody');
  expect(() => applyMissionCodexHome({ HOME: h.root, CODEX_HOME: other }, { HOME: h.root }, {}, p)).toThrow(`ELANOUS_CODEX_ACCOUNT=<${names.filter(n => accounts[n]!.credits === false).join(' | ')}>`);
  // the same home with a name is that account, bans included
  expect(applyMissionCodexHome({ HOME: h.root, CODEX_HOME: other }, { HOME: h.root }, { account: free }, p).account).toBe(free);
  expect(() => applyMissionCodexHome({ HOME: h.root, CODEX_HOME: other }, { HOME: h.root }, { account: paid }, ports(h, decide(ban('skip')), false))).toThrow('synthetic ban');
  // no home at all: the policy names one, never an unnamed login
  expect(names).toContain(applyMissionCodexHome({ HOME: h.root }, { HOME: h.root }, {}, p).account!);
  // a host without any declared account (its own single login) goes on as before
  expect(applyMissionCodexHome({ HOME: h.root, CODEX_HOME: other }, { HOME: h.root }, {}, { ...p, accounts: () => [] })).toMatchObject({ account: null, home: null });
});

test('mission: the detached worker still knows the account its parent named', () => {
  const h = host(), worker: Record<string, string | undefined> = { HOME: h.root };
  pinCodexWorkerHome(worker, { HOME: h.root, ELANOUS_CODEX_ACCOUNT: free }, ports(h, decide(), false));
  expect(worker).toEqual({ HOME: h.root, CODEX_HOME: h.homes[free] });
  expect(applyMissionCodexHome({ ...worker }, worker, {}, ports(h, decide(), false)).account).toBe(free);
});

test('direct provider and codex app-server child: a banned named account throws instead of running on ~/.codex', () => {
  const { root, homes } = host();
  const ledger = join(root, 'ledger.jsonl');
  writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml(PACK));
  writeFileSync(ledger, `${JSON.stringify(ban('skip'))}\n`);
  writeFileSync(join(root, 'auth.json'), JSON.stringify({ version: 1, providers: {} }));
  Object.assign(process.env, { LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'none.yaml'), RESOURCE_FACTS_LEDGER: ledger });
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  const deps = { storePath: join(root, 'auth.json') };
  expect(() => resolveCodexAccountForRun({ HOME: root, ELANOUS_CODEX_ACCOUNT: paid }, deps)).toThrow('synthetic ban');
  // no account in the store: the old exits returned the default account, and the child env came back empty (= ~/.codex)
  expect(() => rotatedCodexChildEnv({ HOME: root }, deps)).toThrow('synthetic ban');
  // a name with no home here silently meant the default account — the ban covers that too
  expect(() => resolveCodexAccountForRun({ HOME: root, ELANOUS_CODEX_ACCOUNT: free }, deps)).toThrow('synthetic ban');
  expect(resolveCodexAccountForRun({ HOME: root, ELANOUS_CODEX_ACCOUNT: free, ELANOUS_CODEX_ACCOUNT_HOME: homes[free] }, deps).name).toBe(free);
});

test('owner push: a banned login never leaves HQ and is named in the receipt', async () => {
  const until = Date.now() + 864e5;
  let shipped: string[] = [];
  const r = await pushFreshCodexMirrors([paid, free], {
    refused: a => (a === paid ? 'synthetic ban' : null), minLeftH: 1, isLeaseHolder: () => true,
    refresh: async () => ({ ok: true, beforeH: null, afterH: null }),
    read: () => ({ elanousAuth: JSON.stringify({ version: 1, providers: { 'openai-codex': { tokens: { expiresAt: until } } } }), codexAuth: '{}', ghToken: '' }),
    deliver: ms => { shipped = ms.map(m => m.account); },
  });
  expect(shipped).toEqual([free]);
  expect(r.skipped).toEqual([{ account: paid, reason: 'policy-refused' }]);
});

test('a capsule follows its host\'s ledger: a skip closes a free account too, and an allow above a deny opens the paid one', () => {
  const home = mkdtempSync(join(tmpdir(), 'codex-host-ban-')); roots.push(home);
  const set = (by: 'OP' | 'GUARDIAN', action: 'skip' | 'credits_deny' | 'credits_allow', account: string) => {
    const o = buildOverrideSet({ by, scope: `${CODEX_PROVIDER_ID}:${account}`, action, why: `synthetic ${by} ${action}`, now }, loaded.pack!.overrides.defaultHours, []);
    if ('error' in o) throw Error(o.error);
    return o.event;
  };
  // The capsule is another process with its own empty state: the shipped ports read the host's ledger under HOME.
  const capsule = (...events: ReturnType<typeof set>[]): Record<string, string | null> => {
    const file = resourceLedgerPath(join(home, '.elanous')); rmSync(file, { force: true });
    for (const e of events) recordLlmPolicyEvent(e, file);
    const state = join(home, 'capsule'); mkdirSync(state, { recursive: true });
    const r = Bun.spawnSync([process.execPath, '-e', `const { liveCodexRefusalPorts, codexAccountRefusal } = await import(${JSON.stringify(join(import.meta.dir, 'codex-account-refusal.ts'))});
      console.log('ANSWER' + JSON.stringify(Object.fromEntries(${JSON.stringify([paid, free])}.map(a => [a, codexAccountRefusal(a, { ...liveCodexRefusalPorts, hqUnread: () => false })]))));`],
    { env: { PATH: process.env.PATH!, HOME: home, NODE_ENV: 'production', ELANOUS_STATE_DIR: state, ELANOUS_CONFIG_PATH: join(state, 'config.json'), LLM_ACCOUNT_POLICY_PACK: PACK } });
    const line = r.stdout.toString().split('\n').find(l => l.startsWith('ANSWER'));
    if (!line) throw Error(r.stderr.toString().slice(0, 800));
    return JSON.parse(line.slice(6));
  };
  expect(capsule()[free]).toBeNull();
  const free1 = capsule(set('OP', 'skip', free));
  expect(free1[free]).toContain("this host's ban"); expect(free1[free]).toContain('synthetic OP skip');
  expect(capsule(set('OP', 'credits_deny', free))[free]).toBeNull();
  expect(capsule(set('OP', 'credits_deny', paid))[paid]).toContain('synthetic OP credits_deny');
  expect(capsule(set('GUARDIAN', 'credits_deny', paid), set('OP', 'credits_allow', paid))[paid] ?? '').not.toContain("this host's ban");
}, 60_000);
