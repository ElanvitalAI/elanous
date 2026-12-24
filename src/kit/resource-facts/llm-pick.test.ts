// LLM-PICK-RESOLVER — `eln llm pick` follows the ledgers with no shell edit: a home move, a window reset, a stale signal and
// a policy cap change each change the answer. Literal expectations (rule 11): account names, homes and verdicts are spelled here.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLlmAccountPack, resetLlmAccountPackCache } from './llm-accounts.js';
import { decideLlmAccounts, resetLlmDecisionCache } from './llm-decide.js';
import { llmAccountsViewYaml } from './llm-pack.js';
import { judgeAccount, liveAccountHomes, pickLlm, remoteMirrorHome, remoteMirrorHomeIfPresent, type AccountHomes, type HomeSignal, type PickInput } from './llm-pick.js';
import type { ResolvedModel } from './llm-roles.js';

let dir = '';
const saved: Record<string, string | undefined> = {};
const ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  dir = mkdtempSync(join(tmpdir(), 'llm-pick-'));
  writeFileSync(join(dir, 'pack.yaml'), llmAccountsViewYaml());
  process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml');
  process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
  process.env.ELANOUS_STATE_DIR = join(dir, 'state');
  resetLlmAccountPackCache(); resetLlmDecisionCache();
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date('2026-12-02T09:00:00Z');
const codexStep: ResolvedModel = { alias: 'terra', provider: 'openai-codex', model: 'codex-terra', pays: 'subscription', runtime: null };
const glmStep: ResolvedModel = { alias: 'glm', provider: 'zai', model: 'zai-glm', pays: 'subscription', runtime: null };
const acpStep: ResolvedModel = { alias: 'claude-acp', provider: 'claude', model: 'claude-acp', pays: 'subscription', runtime: null };
const sig = (home: string, usedPercent: number, ageMin: number, state: HomeSignal['state'] = 'fresh'): HomeSignal => ({ home, usedPercent, ageMin, state });

function input(o: { overlay?: string; homes?: Record<string, string[]>; signals?: Record<string, HomeSignal[]>; account?: string | null; host?: string | null; order?: ResolvedModel[] } = {}): PickInput {
  if (o.overlay !== undefined) writeFileSync(join(dir, 'overlay.yaml'), o.overlay);
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  const loaded = loadLlmAccountPack();
  expect(loaded.errors).toEqual([]);
  const decision = decideLlmAccounts({ loaded, state: null, events: [], now: NOW });
  const homes = (p: string, a: string): AccountHomes => ({ homes: p === 'openai-codex' ? o.homes?.[a] ?? [`/h/.codex-${a}`] : [], mismatched: [] });
  return {
    use: 'implement', tier: 'medium', provider: 'openai-codex', account: o.account ?? null, host: o.host ?? null, decision, phase: 'subscription',
    order: o.order ?? [codexStep, glmStep], homes, signals: (_p, a) => o.signals?.[a] ?? [], remoteHome: (_p, a) => remoteMirrorHome(a), pace: {},
  };
}

describe('pickLlm — the shells hold no value; the ledgers move the answer', () => {
  test('remote mirror excludes default when msb1 holds only team and third', () => {
    const probe = { accounts: ['team', 'third'].map(account => ({ account, auth: true, config: true, expiresAt: NOW.getTime() + 60000, lastRefresh: null, mtimeMs: null, refresh: false })), leases: [] };
    expect(remoteMirrorHomeIfPresent('default', probe, NOW.getTime())).toBeNull();
    expect(remoteMirrorHomeIfPresent('team', probe, NOW.getTime())).toBe('$HOME/.elanous/remote-parent-credentials/cli-mirror/codex-accounts/team');
    expect(remoteMirrorHomeIfPresent('team', null, NOW.getTime())).toBeNull();
    expect(remoteMirrorHomeIfPresent('team', { accounts: [], leases: [] }, NOW.getTime())).toBeNull();
    expect(remoteMirrorHomeIfPresent('team', { ...probe, accounts: [{ ...probe.accounts[0]!, expiresAt: NOW.getTime() }] }, NOW.getTime())).toBeNull();
    expect(remoteMirrorHomeIfPresent('team', { ...probe, accounts: [{ ...probe.accounts[0]!, consumerIssue: 'unreadable' as const }] }, NOW.getTime())).toBeNull();
    const i = input({ host: 'msb1', order: [codexStep] });
    const result = pickLlm({ ...i, use: 'review', decision: { ...i.decision, route: { ...i.decision.route, 'openai-codex': ['default', 'team', 'third'] } }, remoteHome: (_p, a) => remoteMirrorHomeIfPresent(a, probe, NOW.getTime()) });
    expect([result.account, result.candidates[0]?.account, result.candidates[0]?.verdict]).toEqual(['team', 'default', 'refused']);
    const none = pickLlm({ ...i, remoteHome: () => null });
    expect(none.verdict).toBe('refused');
    expect(none.why).toContain('msb1');
    const full = (a: string) => [sig(`/h/.codex-${a}`, 100, 1)];
    const capped = input({ host: 'msb1', order: [codexStep], overlay: 'providers:\n  openai-codex:\n    accounts:\n      default: { credits: false }\n', signals: { team: full('team'), third: full('third'), fourth: full('fourth'), default: full('default') } });
    const closed = pickLlm({ ...capped, remoteHome: (_p, a) => remoteMirrorHomeIfPresent(a, probe, NOW.getTime()) });
    expect(closed.verdict).toBe('refused');
    expect(closed.why).toContain('msb1');
    expect(closed.candidates.map(c => c.account)).toEqual(['team', 'third', 'fourth', 'default']);
  });
  test('baseline: the pack order (team first) · the declared home · subscription with usage unknown', () => {
    const r = pickLlm(input());
    expect([r.verdict, r.provider, r.account, r.home, r.model]).toEqual(['subscription', 'openai-codex', 'team', '/h/.codex-team', 'codex-terra']);
    expect(r.why).toBe('usage unknown (no signal) — subscription first');
  });
  test('scene 1 · home move: a re-login moves the account to a new home — the pick follows with no shell edit', () => {
    expect(pickLlm(input({ homes: { team: ['/h/.codex-team-owner'] } })).home).toBe('/h/.codex-team-owner');
    expect(pickLlm(input({ homes: { team: ['/h/.codex-new'] } })).home).toBe('/h/.codex-new');
  });
  test('scene 2 · window reset passed: an old «100 %» is unknown → subscription first', () => {
    const before = pickLlm(input({ account: 'team', signals: { team: [sig('/h/.codex-team-owner', 100, 30)] } }));
    expect([before.verdict, before.candidates[0]!.why]).toEqual(['refused', 'subscription full (100% ≥ cap 95% · /h/.codex-team-owner 30 min) · credits off ([pack] providers.openai-codex.accounts.team.credits=false)']);
    const after = pickLlm(input({ account: 'team', signals: { team: [sig('/h/.codex-team-owner', 100, 30, 'reset-passed')] } }));
    expect([after.verdict, after.account, after.signalState, after.usedPercent]).toEqual(['subscription', 'team', 'reset-passed', null]);
  });
  test('scene 3 · stale signal: 31 h old «100 %» is unknown · a fresh home of the same account wins over it', () => {
    const stale = pickLlm(input({ account: 'team', signals: { team: [sig('/h/.codex-team-owner', 100, 1879, 'stale')] } }));
    expect([stale.verdict, stale.signalAge, stale.signalState]).toEqual(['subscription', 1879, 'stale']);
    const both = pickLlm(input({ account: 'team', signals: { team: [sig('/h/.codex-team-owner', 100, 1879, 'stale'), sig('/h/.codex-new', 3, 2)] } }));
    expect([both.verdict, both.usedPercent, both.signalAge, both.why]).toEqual(['subscription', 3, 2, 'subscription 3% < cap 95% (/h/.codex-new 2 min)']);
  });
  test('scene 4 · policy cap change: the overlay lowers the cap — the same 85 % flips from run to refused (next account picked)', () => {
    const signals = { team: [sig('/h/.codex-team', 85, 5)] };
    expect(pickLlm(input({ signals })).account).toBe('team');
    const capped = pickLlm(input({ signals, overlay: 'providers:\n  openai-codex:\n    accounts:\n      team: { subscription_cap_percent: 80 }\n' }));
    expect([capped.verdict, capped.account]).toEqual(['subscription', 'third']);
    expect(capped.candidates[0]).toMatchObject({ account: 'team', verdict: 'refused', why: 'subscription full (85% ≥ cap 80% · /h/.codex-team 5 min) · credits off ([pack] providers.openai-codex.accounts.team.credits=false)' });
  });
  test('credits: a full window with credits allowed → credits · no subscription and no credits anywhere → refused with every reason', () => {
    const full = (h: string) => [sig(h, 100, 1)];
    const r = pickLlm(input({ signals: { team: full('/h/.codex-team'), third: full('/h/.codex-third'), fourth: full('/h/.codex-fourth'), default: full('/h/.codex-default') } }));
    expect([r.verdict, r.account]).toEqual(['credits', 'default']);
    const none = pickLlm(input({ overlay: 'providers:\n  openai-codex:\n    accounts:\n      default: { credits: false }\n', signals: { team: full('/h/.codex-team'), third: full('/h/.codex-third'), fourth: full('/h/.codex-fourth'), default: full('/h/.codex-default') } }));
    expect(none.verdict).toBe('refused');
    expect(none.candidates.map(c => `${c.account} ${c.verdict}`)).toEqual(['team refused', 'third refused', 'fourth refused', 'default refused']);
  });
  test('a remote host gets the CLI-mirror home · no provider filter falls through to the next roles step', () => {
    expect(pickLlm(input({ host: 'remote-a' })).home).toBe('$HOME/.elanous/remote-parent-credentials/cli-mirror/codex-accounts/team');
    expect(remoteMirrorHome('default')).toBe('$HOME/.elanous/remote-parent-credentials/cli-mirror/codex-default');
    const i = { ...input({ order: [acpStep] }), provider: null };
    expect(pickLlm(i)).toMatchObject({ verdict: 'subscription', provider: 'claude', account: null, home: null, model: 'claude-acp' });
  });
  test('no local home with a login → refused for that account (never a guessed path)', () => {
    const r = pickLlm(input({ account: 'team', homes: { team: [] } }));
    expect([r.verdict, r.why]).toEqual(['refused', 'nothing may run hand-hard on openai-codex now — openai-codex:team no local CODEX_HOME holds a login of team']);
  });
});

describe('judgeAccount · liveAccountHomes', () => {
  test('no account in the pack → refused', () => {
    expect(judgeAccount(undefined, 'implementation', []).verdict).toBe('refused');
  });
  test('homes: declared order first · the store home merged · one path once · another account\'s login dropped', () => {
    const root = mkdtempSync(join(tmpdir(), 'llm-pick-homes-'));
    try {
      const mk = (name: string) => { const h = join(root, name); mkdirSync(h); writeFileSync(join(h, 'auth.json'), '{}'); return h; };
      const owner = mk('.codex-team-owner'); const store = mk('.codex-new'); const other = mk('.codex-other'); const empty = join(root, '.codex-nologin'); mkdirSync(empty);
      const tag = (h: string) => (h === other ? 'tag-b' : 'tag-a');
      const r = liveAccountHomes('openai-codex', 'team', [owner, other, empty, store], store, tag);
      expect(r).toEqual({ homes: [owner, store], mismatched: [other] });
      expect(liveAccountHomes('zai', 'plan-5h', [owner], null, tag)).toEqual({ homes: [], mismatched: [] });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
