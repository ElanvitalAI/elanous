// LLM-PICK-RESOLVER (0.4.4 P0 · 대표 12-02 16:3x «방금 문제가 난 것 — 고정 값밖에 처리 못 하는 구조로 보입니다»).
//
// S: the operating shells that launch a codex CLI (seat-codex · seat-codex-remote · host-maint-window · review-remote) each
//    carried their own copy of the answer: account → CODEX_HOME (team = one fixed owner home), a usage cap (80/85 %), an
//    old policy verdict («default = credit risk», 11-14) and an absolute CODEX_HOME. 12-02 the ledgers moved (the codex
//    windows reset · re-logins moved homes · mix.yaml pacing) and none of the copies did — one shell read an owner home's
//    11-30 «100 %» for two days and kept the team account out (a self-lock: never picked → never re-measured).
// C: a judgement that lives in N copies is wrong N ways the day the facts change; the guardian's last-known-good policy
//    copy (frozen keys) was the same shape.
// Q: one place that answers «for this use on this host: which account, which home, which model, may it run now, and why»
//    from the live ledgers — so a shell holds no value at all?
// A: `eln llm pick --use <implement|hand|review|author> [--tier] [--provider] [--account] [--host] --json` →
//    {account, home, model, verdict, why, signalAge, …}. The order is the roles table (llm/roles.yaml · live subscription
//    phase); the accounts are the ONE llm-accounts decision (pack ⊕ overlay ⊕ guardian levels ⊕ overrides — caps, skip,
//    credits, mix.yaml pace demotion); the homes are llm/accounts.yaml `homes` ⊕ the account store's home, merged by account
//    tag (a hash of the account id — two homes of one login are ONE account, a home of another account is dropped); the
//    usage is the freshest FRESH quota signal of any of those homes — older than the signal window or past its window's
//    reset = unknown → subscription first (credits only on a confirmed exhaustion). A remote host gets the CLI-mirror home.
//
// 세 얼굴: 관측 = `eln llm pick … --json` (candidates: every account looked at with its verdict and why) · 판단 근거 =
//          llm/roles.yaml ⊕ llm/accounts.yaml (homes · caps · credits) ⊕ the guardian levels ⊕ quota signals / 수복과 인계 =
//          a refused pick exits 4 with the reasons — the caller refuses with them (never a hardcoded fallback account).
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AccountDecision, LlmAccountDecision, UsePaymentRoute } from './llm-decide.js';
import type { LlmUse } from './llm-accounts.js';
import type { ResolvedModel, SubscriptionPhase } from './llm-roles.js';

export const PICK_USES = ['implement', 'hand', 'review', 'author'] as const;
export type PickUse = typeof PICK_USES[number];
export const PICK_TIERS = ['hard', 'medium', 'easy'] as const;
export type PickTier = typeof PICK_TIERS[number];

/** The roles row (llm/roles.yaml `use`) a pick use reads. */
export const roleUseOf = (use: PickUse, tier: PickTier): string =>
  use === 'implement' ? 'hand-hard' : use === 'hand' ? `hand-${tier}` : use;
/** The llm-accounts `uses` key a pick use is checked against. */
export const llmUseOf = (use: PickUse): LlmUse => (use === 'review' ? 'review' : use === 'author' ? 'authoring' : 'implementation');
/** Route / snapshot provider names → pack provider names. */
const packProvider = (p: string): string => (p === 'codex' ? 'openai-codex' : p);

export interface HomeSignal { readonly home: string; readonly usedPercent: number | null; readonly ageMin: number | null; readonly state: 'fresh' | 'stale' | 'reset-passed' }
export interface AccountHomes {
  /** Local homes of this account that hold a login (declared order first, then the account store's) — the pick takes [0]. */
  readonly homes: readonly string[];
  /** Declared or stored homes logged in to ANOTHER account (dropped · shown). */
  readonly mismatched: readonly string[];
}
export type PickVerdict = 'subscription' | 'credits' | 'refused';
export interface PickCandidate {
  readonly provider: string; readonly account: string | null; readonly model: string; readonly verdict: PickVerdict; readonly why: string;
  readonly usedPercent: number | null; readonly signalAge: number | null; readonly signalState: HomeSignal['state'] | 'none';
}
export interface PickResult {
  readonly use: PickUse; readonly roleUse: string; readonly phase: SubscriptionPhase; readonly host: string | null;
  readonly provider: string | null; readonly account: string | null; readonly home: string | null; readonly homes: readonly string[];
  /** FLEET-CAPSULE-MIX: the runtime provider that runs `model` (`glm`) when the payer (`provider`, `zai`) differs · absent = `provider`. */
  readonly runtimeProvider?: string | null;
  readonly model: string | null; readonly alias: string | null; readonly verdict: PickVerdict; readonly why: string;
  readonly usedPercent: number | null; readonly capPercent: number | null; readonly signalAge: number | null; readonly signalState: HomeSignal['state'] | 'none';
  readonly pace: { readonly pace: number | null; readonly state: string } | null;
  readonly candidates: readonly PickCandidate[];
}

export interface PickInput {
  readonly use: PickUse; readonly tier: PickTier;
  /** Only this provider (pack name · `codex` accepted) — a shell that launches the codex CLI asks for `openai-codex`. */
  readonly provider: string | null;
  /** Pin one account (the verdict still applies — a pinned account the ledgers refuse is refused). */
  readonly account: string | null;
  /** null / `local` = this machine · any other = a remote host (its CLI-mirror home). */
  readonly host: string | null;
  readonly decision: LlmAccountDecision;
  readonly phase: SubscriptionPhase;
  /** The roles order ⊕ fallback of the use in `phase` (resolved). */
  readonly order: readonly ResolvedModel[];
  readonly homes: (provider: string, account: string) => AccountHomes;
  readonly signals: (provider: string, account: string, homes: AccountHomes) => readonly HomeSignal[];
  /** why this account may not run on the asked host (its login stays elsewhere) */
  readonly elsewhere?: (provider: string, account: string) => string | null;
  readonly remoteHome: (provider: string, account: string) => string | null;
  readonly pace: Readonly<Record<string, { readonly pace: number | null; readonly state: string }>>;
  /** AUTHORING-PAYS-CREDITS: the per-use payment rule (author) · absent = the ordinary rule. */
  readonly payment?: (provider: string, use: LlmUse) => UsePaymentRoute;
  /** LLM-CURVE-BYPASS-PATHS: the usage-curve factor of a payer now (0 = the step is never chosen · absent = no gate; the live
   *  wrapper `livePick` always passes the live curve). */
  readonly payerCurve?: (payer: string) => number;
}

const isLocal = (host: string | null): boolean => host === null || host === '' || host === 'local';

/** Pure: the freshest FRESH signal (unknown = null) and the newest signal of any state (for its age). */
export function freshestSignal(signals: readonly HomeSignal[]): { fresh: HomeSignal | null; newest: HomeSignal | null } {
  const byAge = [...signals].sort((a, b) => (a.ageMin ?? Number.POSITIVE_INFINITY) - (b.ageMin ?? Number.POSITIVE_INFINITY));
  return { fresh: byAge.find(s => s.state === 'fresh' && s.usedPercent !== null) ?? null, newest: byAge[0] ?? null };
}

/** Pure: one account's verdict for this use (subscription first · credits only on a confirmed full window). */
export function judgeAccount(a: AccountDecision | undefined, use: LlmUse, signals: readonly HomeSignal[]): { verdict: PickVerdict; why: string; usedPercent: number | null; signalAge: number | null; signalState: HomeSignal['state'] | 'none' } {
  const { fresh, newest } = freshestSignal(signals);
  const sig = { usedPercent: fresh?.usedPercent ?? null, signalAge: (fresh ?? newest)?.ageMin ?? null, signalState: (fresh ?? newest)?.state ?? 'none' as const };
  if (!a) return { verdict: 'refused', why: 'not in the llm-accounts pack', ...sig };
  if (a.uses[use] === false) return { verdict: 'refused', why: `never for ${use} (llm/accounts.yaml uses)`, ...sig };
  const unknown = fresh === null
    ? `usage unknown (${newest ? `newest signal ${newest.home} ${newest.usedPercent ?? '?'}% ${newest.ageMin ?? '?'} min · ${newest.state}` : 'no signal'}) — subscription first`
    : null;
  if (a.subscriptionRoutable) {
    if (fresh && a.capPercent !== null && fresh.usedPercent! >= a.rotateAtPercent) {
      const full = `subscription full (${fresh.usedPercent}% ≥ cap ${a.rotateAtPercent}% · ${fresh.home} ${fresh.ageMin} min)`;
      return a.credits.value ? { verdict: 'credits', why: `${full} → credits (${a.credits.winner?.why ?? 'policy'})`, ...sig } : { verdict: 'refused', why: `${full} · credits off (${a.credits.winner?.why ?? 'policy'})`, ...sig };
    }
    return { verdict: 'subscription', why: unknown ?? `subscription ${fresh!.usedPercent}% < cap ${a.capPercent ?? '-'}% (${fresh!.home} ${fresh!.ageMin} min)`, ...sig };
  }
  if (a.credits.value) return { verdict: 'credits', why: `subscription not routable (${a.skip.winner?.why ?? `level ${a.level}`}) → credits (${a.credits.winner?.why ?? 'policy'})`, ...sig };
  return { verdict: 'refused', why: `not routable — ${a.skip.winner?.why ?? `level ${a.level}`} · credits off (${a.credits.winner?.why ?? 'policy'})`, ...sig };
}

/** Pure: THE pick. */
export function pickLlm(input: PickInput): PickResult {
  const { decision: d, use } = input;
  const roleUse = roleUseOf(use, input.tier);
  const llmUse = llmUseOf(use);
  const want = input.provider ? packProvider(input.provider) : null;
  const candidates: PickCandidate[] = [];
  // FLEET-CAPSULE-MIX: a step is asked for by its payer (hands.yaml models.<id>.accounts — `zai` pays for `glm`) or its runtime provider
  const payerOf = (s: ResolvedModel): string => packProvider(s.payer ?? s.provider);
  const steps = input.order.filter(s => !want || payerOf(s) === want || packProvider(s.provider) === want);
  const base = { use, roleUse, phase: input.phase, host: isLocal(input.host) ? null : input.host };
  const refused = (why: string): PickResult => ({ ...base, provider: want, account: input.account, home: null, homes: [], model: steps[0]?.model ?? null, alias: steps[0]?.alias ?? null,
    verdict: 'refused', why, usedPercent: null, capPercent: null, signalAge: null, signalState: 'none', pace: null, candidates });
  if (!steps.length) return refused(`no step${want ? ` on ${want}` : ''} for use ${roleUse} in phase ${input.phase} (llm/roles.yaml)`);
  const seen = new Set<string>();
  for (const step of steps) {
    const p = payerOf(step);
    const runtime = step.payer && packProvider(step.provider) !== p ? { runtimeProvider: step.provider } : {};
    if ((input.payerCurve?.(p) ?? 1) <= 0) { // LLM-CURVE-BYPASS-PATHS: a payer the usage curve turned off is skipped (with or without an account table)
      candidates.push({ provider: p, account: null, model: step.model, verdict: 'refused', why: `${p} — usage curve ×0 (mix.yaml usage_curve)`, usedPercent: null, signalAge: null, signalState: 'none' });
      continue;
    }
    const accountsOf = d.accounts.filter(a => a.provider === p);
    if (!accountsOf.length) {
      // A route with no account table (ACP channels · a CLI with its own login): the roles order is the whole answer.
      if (input.account) { candidates.push({ provider: p, account: null, model: step.model, verdict: 'refused', why: `account ${input.account} pinned — ${p} has no accounts`, usedPercent: null, signalAge: null, signalState: 'none' }); continue; }
      candidates.push({ provider: p, account: null, model: step.model, verdict: 'subscription', why: `${step.alias} — ${p} has no account table (its own login)`, usedPercent: null, signalAge: null, signalState: 'none' });
      return { ...base, provider: p, account: null, home: null, homes: [], ...runtime, model: step.model, alias: step.alias, verdict: 'subscription', why: candidates.at(-1)!.why,
        usedPercent: null, capPercent: null, signalAge: null, signalState: 'none', pace: null, candidates };
    }
    // AUTHORING-PAYS-CREDITS: a use that pays by credits only on this provider follows its own rule (never a subscription window).
    const pay = input.payment?.(p, llmUse);
    let names: string[];
    let creditPay: string | null = null;
    if (pay && pay.route !== 'policy') {
      const no = pay.route === 'exhausted' ? pay.why : input.account && input.account !== pay.account ? `${llmUse} pays credits on ${pay.account} only (${pay.why})` : null;
      if (no) { candidates.push({ provider: p, account: input.account, model: step.model, verdict: 'refused', why: no, usedPercent: null, signalAge: null, signalState: 'none' }); continue; }
      names = [(pay as Extract<UsePaymentRoute, { route: 'credit' }>).account];
      creditPay = pay.why;
    } else {
      const route = d.route[p] ?? [];
      const credit = d.creditRoute[p]?.accounts ?? [];
      names = input.account ? [input.account] : [...new Set([...route, ...credit, ...accountsOf.map(a => a.account)])];
    }
    for (const name of names) {
      const key = `${p}:${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const a = accountsOf.find(x => x.account === name);
      const homes = input.homes(p, name);
      const j = judgeAccount(a, llmUse, input.signals(p, name, homes));
      let verdict = j.verdict; let why = j.why;
      const away = input.elsewhere?.(p, name) ?? null;
      if (away) { verdict = 'refused'; why = away; }
      if (creditPay && verdict !== 'refused') { verdict = 'credits'; why = creditPay; }
      const home = p !== 'openai-codex' ? null : isLocal(input.host) ? homes.homes[0] ?? null : input.remoteHome(p, name);
      if (verdict !== 'refused' && p === 'openai-codex' && !home) { verdict = 'refused'; why = isLocal(input.host) ? `no local CODEX_HOME holds a login of ${name}${homes.mismatched.length ? ` (another account in ${homes.mismatched.join(', ')})` : ''}` : `no verified CLI-mirror home for ${name} on ${input.host}`; }
      candidates.push({ provider: p, account: name, model: step.model, verdict, why, usedPercent: j.usedPercent, signalAge: j.signalAge, signalState: j.signalState });
      if (verdict === 'refused') continue;
      const pace = input.pace[key];
      return { ...base, provider: p, account: name, home, homes: homes.homes, ...runtime, model: step.model, alias: step.alias, verdict, why,
        usedPercent: j.usedPercent, capPercent: a?.capPercent ?? null, signalAge: j.signalAge, signalState: j.signalState,
        pace: pace ? { pace: pace.pace, state: pace.state } : null, candidates };
    }
  }
  return refused(`nothing may run ${roleUse}${want ? ` on ${want}` : ''}${isLocal(input.host) ? '' : ` on host ${input.host}`} now — ${candidates.map(c => `${c.provider}${c.account ? `:${c.account}` : ''} ${c.why}`).join(' · ')}`);
}

// ── live ports ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const expand = (h: string): string => h.replace(/^~(?=\/|$)/u, homedir());
const real = (h: string): string => { try { return realpathSync(h); } catch { return h; } };

/** Live: the account's local homes — llm/accounts.yaml `homes` (declared order) ⊕ the account store's home, one per path,
 *  kept only while they hold a login of the SAME account (account tag) as the account store's home. */
export function liveAccountHomes(provider: string, account: string, declared: readonly string[], storeHome: string | null, tagOf: (home: string) => string | null): AccountHomes {
  if (provider !== 'openai-codex') return { homes: [], mismatched: [] };
  const all: string[] = [];
  for (const h of [...declared.map(expand), ...(storeHome ? [storeHome] : [])]) if (!all.some(x => real(x) === real(h))) all.push(h);
  const withLogin = all.filter(h => existsSync(join(h, 'auth.json')));
  const ref = (storeHome && existsSync(join(storeHome, 'auth.json')) ? tagOf(storeHome) : null) ?? (withLogin[0] ? tagOf(withLogin[0]) : null);
  const homes: string[] = []; const mismatched: string[] = [];
  for (const h of withLogin) {
    const t = tagOf(h);
    if (ref !== null && t !== null && t !== ref) mismatched.push(h); else homes.push(h);
  }
  return { homes, mismatched };
}

/** The CLI-mirror CODEX_HOME of an account on a remote host (the owner's mirror push layout · `$HOME` expands there). */
export function remoteMirrorHome(account: string): string {
  const { CODEX_OWNER_MIRROR_RELATIVE_PATH } = require('../../oauth/codex-owner-mirror.js') as typeof import('../../oauth/codex-owner-mirror.js');
  const root = `$HOME/.elanous/${dirname(CODEX_OWNER_MIRROR_RELATIVE_PATH)}`;
  return account === 'default' ? `${root}/codex-default` : `${root}/codex-accounts/${account}`;
}

/** A path is usable only when the guardian's host probe actually observed its login. */
export function remoteMirrorHomeIfPresent(account: string, probe: import('../credential-keeper/remote-mirror.js').RemoteProbe | null, nowMs: number): string | null {
  const row = probe?.accounts.find(a => a.account === account);
  if (!row?.auth || row.refresh || row.expiresAt === null || row.expiresAt <= nowMs || row.consumerIssue || (row.consumerExpiresAt !== undefined && (row.consumerExpiresAt === null || row.consumerExpiresAt <= nowMs))) return null;
  return remoteMirrorHome(account);
}

export interface LivePickOptions { readonly use: PickUse; readonly tier?: PickTier; readonly provider?: string | null; readonly account?: string | null; readonly host?: string | null; readonly now?: Date }

/** Live: the pick on this machine's ledgers. Never throws (a failure = a refused pick with the reason). */
export function livePick(o: LivePickOptions): PickResult {
  const now = o.now ?? new Date();
  const tier = o.tier ?? 'medium';
  try {
    const dec = require('./llm-decide.js') as typeof import('./llm-decide.js');
    const acc = require('./llm-accounts.js') as typeof import('./llm-accounts.js');
    const roles = require('./llm-roles.js') as typeof import('./llm-roles.js');
    const packMod = require('./llm-pack.js') as typeof import('./llm-pack.js');
    const decision = dec.llmAccountDecision('llm-pick', now);
    const raw = packMod.loadLlmPack().raw;
    const phase = raw ? roles.currentSubscriptionPhase(raw).phase : 'subscription';
    const mf = raw?.roles ? roles.modelForIn(raw, { use: roleUseOf(o.use, tier) }, phase) : null;
    const order = mf ? [...mf.order, ...mf.fallback] : [];
    const pack = acc.loadLlmAccountPack().pack;
    let store: Array<{ name: string; home: string }> = [];
    try { store = (require('../../oauth/codex-account-store.js') as typeof import('../../oauth/codex-account-store.js')).inspectCodexRotation().candidates.map(c => ({ name: c.name, home: c.home })); } catch { store = []; }
    const { codexAccountTag } = require('../credential-keeper/remote-mirror.js') as typeof import('../credential-keeper/remote-mirror.js');
    const homesMemo = new Map<string, AccountHomes>();
    const homes = (p: string, a: string): AccountHomes => {
      const k = `${p}:${a}`;
      if (!homesMemo.has(k)) homesMemo.set(k, liveAccountHomes(p, a, pack?.providers[p]?.accounts[a]?.homes ?? [], store.find(s => s.name === a)?.home ?? null, h => codexAccountTag(h)));
      return homesMemo.get(k)!;
    };
    const signals = (p: string, _a: string, h: AccountHomes): HomeSignal[] => {
      if (p !== 'openai-codex' || !h.homes[0]) return [];
      try { return (require('../../budget/unified-usage.js') as typeof import('../../budget/unified-usage.js')).codexHomeSignals(h.homes[0], now.getTime()); } catch { return []; }
    };
    let pace: PickInput['pace'] = {};
    try { pace = (require('./llm-mix.js') as typeof import('./llm-mix.js')).livePaceById(now.getTime()); } catch (error) {
      const { remoteHandHqEln } = require('../remote-hand/hq-ledger.js') as typeof import('../remote-hand/hq-ledger.js');
      if (remoteHandHqEln()) throw error;
      pace = {};
    }
    let remoteProbe: import('../credential-keeper/remote-mirror.js').RemoteProbe | null | undefined;
    return pickLlm({ use: o.use, tier, provider: o.provider ?? null, account: o.account ?? null, host: o.host ?? null, decision, phase, order,
      elsewhere: (p, a) => p !== 'openai-codex' ? null : (require('./codex-account-refusal.js') as typeof import('./codex-account-refusal.js')).codexOwnerOnlyRefusal(a, isLocal(o.host ?? null) ? undefined : o.host!),
      homes, signals, remoteHome: (p, a) => {
        if (p !== 'openai-codex' || isLocal(o.host ?? null)) return null;
        if (remoteProbe === undefined) remoteProbe = (require('../credential-keeper/remote-mirror.js') as typeof import('../credential-keeper/remote-mirror.js')).remoteMirrorProbe(o.host!, 10);
        return remoteMirrorHomeIfPresent(a, remoteProbe, now.getTime());
      }, pace,
      payment: (p, u) => dec.decideUsePayment(decision, { provider: p, use: u }),
      payerCurve: (p) => { try { return (require('./llm-mix.js') as typeof import('./llm-mix.js')).livePayerCurve(p, now.getTime()); } catch { return 1; } } });
  } catch (e) {
    return { use: o.use, roleUse: roleUseOf(o.use, tier), phase: 'subscription', host: o.host ?? null, provider: o.provider ?? null, account: o.account ?? null, home: null, homes: [], model: null, alias: null,
      verdict: 'refused', why: `pick failed — ${String(e).slice(0, 200)}`, usedPercent: null, capPercent: null, signalAge: null, signalState: 'none', pace: null, candidates: [] };
  }
}

/** `eln llm pick` — JSON (one line) or a human line · exit 4 when refused (the caller refuses with `why`). */
export function runLlmPick(o: LivePickOptions & { readonly json?: boolean }): number {
  const r = livePick(o);
  try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('llm-pick', 'pick', { use: r.use, provider: r.provider, account: r.account, host: r.host, verdict: r.verdict, signalAge: r.signalAge, why: r.why.slice(0, 200) }); } catch { /* observation only */ }
  if (o.json) process.stdout.write(`${JSON.stringify(r)}\n`);
  else {
    process.stdout.write(`${r.verdict === 'refused' ? 'REFUSED' : r.verdict} · ${r.provider ?? '-'}${r.account ? `:${r.account}` : ''} · model ${r.model ?? '-'} · home ${r.home ?? '-'} · phase ${r.phase}\n  why: ${r.why}\n`);
    for (const c of r.candidates) process.stdout.write(`  - ${c.provider}${c.account ? `:${c.account}` : ''} ${c.verdict} · ${c.why}\n`);
  }
  return r.verdict === 'refused' ? 4 : 0;
}
