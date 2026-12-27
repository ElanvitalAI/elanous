// LLM-ACCOUNT-POLICY — the ONE decision every consumer uses: policy pack ⊕ level/phase (guardian ledger fact) ⊕ overrides.
// S: CEO 11-27 16:3x «정책 ⊕ 레벨/국면 ⊕ 오버라이드를 한 함수로 · 모든 소비자가 같은 함수 · explain 으로 사슬을 보여 달라».
// C: the router, codex rotation, credit allow list, Pod snapshot and budget gate each read their own switch; a CEO «no credits»
//    or a guardian «balance under floor» had no place to live that all of them would honor, nor an expiry.
// Q: how are policy, live levels and human/automatic interventions combined, and how does anyone see why?
// A: `decideLlmAccounts` (pure) builds, per knob (credits · skip · demote · tier_down per account; phase · fallback index ·
//    implementation globally), a list of CLAIMS from every layer and takes the highest rank — CEO 60 > safety 50 (YAML hard
//    stops: credit budget/floor levels, deny only) > OP/RES 40 > GUARDIAN auto 30 > phase 20 > level action 10 > pack 0;
//    equal rank → newest. The losing claims stay in the chain (`explainLines`) and disagreeing interventions are reported
//    as conflicts (the guardian journals them). Every override expires (until · or until_event «reset:<resources>»).
//    Faces: observe = `eln policy explain llm-accounts [--account x]` · applied-revision reports (`applied/<consumer>.json`)
//    · judge = this function + `staleConsumers` · heal = an expired override drops out on the next read (back to policy).
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { debug } from '../../debug/log.js';
import type { LlmOverrideSet, LlmPolicyLedgerEvent, LlmStateEvent, OverrideActor } from '../../resource-ledger/llm-policy-events.js';
import { remoteHandHqEln } from '../remote-hand/hq-ledger.js';
import { readHqGuardianState } from './llm-state-watch.js';
import { readReachedPolicy, type ReachedPolicy } from './policy-reach.js';
import { loadLlmAccountPack, PACK_NAME, type Level, type LevelAction, type LlmAccountPack, type LlmUse, type LoadedPack, type UsePayment } from './llm-accounts.js';

export type ClaimLayer = 'CEO' | 'safety' | 'OP' | 'RES' | 'GUARDIAN' | 'TRAIN-MANAGER' | 'phase' | 'level' | 'pack';
export const LAYER_RANK: Readonly<Record<ClaimLayer, number>> = { CEO: 60, safety: 50, OP: 40, RES: 40, GUARDIAN: 30, 'TRAIN-MANAGER': 30, phase: 20, level: 10, pack: 0 };
export interface Claim<V> { readonly value: V; readonly layer: ClaimLayer; readonly why: string; readonly at?: string; readonly overrideId?: string; readonly until?: string }
export interface Knob<V> { readonly value: V; readonly winner: Claim<V> | null; readonly claims: readonly Claim<V>[] }

export interface AccountDecision {
  readonly id: string;
  readonly provider: string;
  readonly account: string;
  readonly capPercent: number | null;
  /** The uses this account may serve (pack `uses` · absent = all). */
  readonly uses: Readonly<Record<string, boolean>>;
  /** AUTHORING-PAYS-CREDITS — per use, how it pays here (pack `uses.<use>: credits_first`). */
  readonly pay: Readonly<Partial<Record<LlmUse, UsePayment>>>;
  readonly creditFloor: number | null;
  readonly dailyCreditBudget: number | null;
  /** The guardian's last credit sample of this account (balance · today's spend) — null = not sampled. */
  readonly creditBalance: number | null;
  readonly creditSpentToday: number | null;
  readonly level: Level;
  readonly creditLevel: Level;
  readonly credits: Knob<boolean>;
  readonly skip: Knob<boolean>;
  readonly demote: Knob<boolean>;
  readonly tierDown: Knob<boolean>;
  /** Routable at all: subscription not skipped, or credits allowed. */
  readonly routable: boolean;
  /** Its SUBSCRIPTION may be routed (not skipped). A skipped account with credits allowed goes on the credits path only. */
  readonly subscriptionRoutable: boolean;
  /** Effective rotate-away threshold: cap, or 0 when skipped without credits. */
  readonly rotateAtPercent: number;
}
export interface Conflict { readonly knob: string; readonly scope: string; readonly winner: string; readonly loser: string }
export interface LlmAccountDecision {
  readonly pack: string;
  /** null = no usable pack — consumers fall back to their legacy config keys. */
  readonly revision: string | null;
  readonly phase: Knob<string> & { readonly since: string | null; readonly pending: string | null };
  readonly fallbackIndex: Knob<number>;
  readonly implementation: Knob<'normal' | 'throttled'>;
  readonly accounts: readonly AccountDecision[];
  /** Effective route order per provider (demoted accounts later; unroutable ones dropped). */
  readonly route: Readonly<Record<string, readonly string[]>>;
  /** LLM-POLICY-CREDIT-MIX-YAML — per provider, the accounts that may spend credits now, in the pack's credit_order
   *  (by_balance_desc = most credit left first, from the guardian's last balance sample · listed = the pack order). */
  readonly creditRoute: Readonly<Record<string, { readonly order: string; readonly accounts: readonly string[] }>>;
  readonly fallback: readonly string[];
  readonly grokWeeklyCapPercent: number | null;
  readonly fallbackModel: string | null;
  readonly overrides: { readonly active: readonly LlmOverrideSet[]; readonly expired: readonly { readonly o: LlmOverrideSet; readonly why: string }[] };
  readonly conflicts: readonly Conflict[];
  readonly stateAt: string | null;
  /** GUARDIAN-STATE-STALE-CREDITS: the guardian state is older than levels.state_max_age_min — read as UNKNOWN (its
   *  subscription levels as L0 · its phase not applied · credit safety stops kept). Absent/null = fresh or no state. */
  readonly stateStale?: { readonly ageMin: number | null; readonly maxMin: number } | null;
  readonly decidedAt: string;
  /** When the ledger (overrides · guardian state) was last read — another process's intervention shows within LEDGER_TTL_MS. */
  readonly ledgerReadAt: string | null;
  readonly warnings: readonly string[];
}

// ── overrides ──

/** Pure: fold the ledger's override events → active ⊕ expired (cleared, past until, until_event seen). */
export function foldOverrides(events: readonly LlmPolicyLedgerEvent[], state: LlmStateEvent | null, now: Date): { active: LlmOverrideSet[]; expired: Array<{ o: LlmOverrideSet; why: string }> } {
  const sets = new Map<string, LlmOverrideSet>();
  const cleared = new Map<string, { by: OverrideActor; at: string; why: string }>();
  for (const e of events) {
    if (e.event !== 'llm-override') continue;
    if (e.op === 'set') { sets.set(e.id, e); cleared.delete(e.id); } else cleared.set(e.id, { by: e.by, at: e.at, why: e.why });
  }
  const active: LlmOverrideSet[] = [];
  const expired: Array<{ o: LlmOverrideSet; why: string }> = [];
  for (const o of sets.values()) {
    const c = cleared.get(o.id);
    if (c && !(c.by === 'TRAIN-MANAGER' && (o.scope !== 'land-decide' || LAYER_RANK[c.by] < LAYER_RANK[o.by]))) { expired.push({ o, why: `cleared by ${c.by} ${c.at} (${c.why})` }); continue; }
    if (Date.parse(o.until) <= now.getTime()) { expired.push({ o, why: `until ${o.until} passed` }); continue; }
    if (o.untilEvent) {
      // Once seen, gone for good: ANY guardian state after the override in which every named resource was back at L0
      // (since after the override) expires it — a level rising again later does not revive it.
      const ids = o.untilEvent.slice('reset:'.length).split(',');
      const seenIn = (st: LlmStateEvent) => ids.every(r => { const l = st.levels[r]; return !!l && l.level === 'L0' && Date.parse(l.since) > Date.parse(o.at); });
      const history = events.filter((e): e is LlmStateEvent => e.event === 'llm-state' && Date.parse(e.at) > Date.parse(o.at));
      const hit = history.find(seenIn) ?? (state && Date.parse(state.at) > Date.parse(o.at) && seenIn(state) ? state : null);
      if (hit) { expired.push({ o, why: `${o.untilEvent} seen at ${hit.at} (all back at L0)` }); continue; }
    }
    active.push(o);
  }
  return { active, expired };
}

/** Does an override's scope reach account `id` for this knob? `<provider>:<account>:credits` reaches the credits knob only —
 *  never the account's subscription routing (skip · demote · tier_down). */
const scopeMatches = (scope: string, id: string, knob: 'credits' | 'routing'): boolean => {
  if (scope === '*') return true;
  if (scope === id || scope === id.split(':')[0]) return true;
  return knob === 'credits' && scope === `${id}:credits`;
};

function pick<V>(claims: Claim<V>[], fallback: V): Knob<V> {
  if (!claims.length) return { value: fallback, winner: null, claims: [] };
  const sorted = [...claims].sort((a, b) => LAYER_RANK[b.layer] - LAYER_RANK[a.layer] || (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0));
  return { value: sorted[0]!.value, winner: sorted[0]!, claims: sorted };
}

const overrideClaim = <V>(o: LlmOverrideSet, value: V): Claim<V> => ({
  value, layer: o.by, why: `override by ${o.by} until ${o.until}${o.untilEvent ? ` or ${o.untilEvent}` : ''} («${o.why}»)`, at: o.at, overrideId: o.id, until: o.until,
});

export interface DecideInput {
  readonly loaded: LoadedPack;
  readonly state: LlmStateEvent | null;
  readonly events: readonly LlmPolicyLedgerEvent[];
  readonly now: Date;
  readonly ledgerReadAt?: string;
  /** LLM-SUBSCRIPTION-PACING (mix.yaml): pace per `<provider>:<account>` — hot = a demote claim (layer level) · inside a provider the
   *  lowest pace goes first (the accounts of one provider even out) · cold = ahead of the even ones. Absent = pack order. */
  readonly pace?: Readonly<Record<string, { readonly pace: number | null; readonly state: string; readonly why: string }>>;
}

/** Pure: THE decision. */
export function decideLlmAccounts(input: DecideInput): LlmAccountDecision {
  const { loaded, state, now } = input;
  const warnings: string[] = [...loaded.errors, ...loaded.warnings];
  const { active, expired } = foldOverrides(input.events, state, now);
  const pack: LlmAccountPack | null = loaded.pack;
  // GUARDIAN-STATE-STALE-CREDITS (대표 12-02 P0): a guardian state older than levels.state_max_age_min is UNKNOWN, not a fact —
  // 12-02 it froze at «every codex account L3 · credits-default» for 5 h after the windows reset and every consumer kept paying
  // credits over a free subscription. Stale → the subscription levels read L0 (subscription first: a really full window is
  // refused by the provider and the rotation moves on), the guardian's phase is not applied, and the credit rows
  // (`…:credits` budget/floor stops · `…:credits:pace`) keep their last value — a stale safety stop only ever stops spending.
  const stateMaxAge = pack?.levels.stateMaxAgeMin;
  const stateStale = stateMaxAge === undefined ? null : staleOf(state, stateMaxAge, now);
  if (stateStale && state) warnings.push(`guardian state ${state.at} is ${stateStale.ageMin ?? '?'} min old (> levels.state_max_age_min ${stateStale.maxMin}) — unknown: subscription levels read L0 (subscription first) · its phase ${state.phase} is not applied · credit safety stops kept`);
  const levelOf = (id: string): Level => (stateStale && !id.includes(':credits') ? 'L0' : state?.levels[id]?.level ?? 'L0');
  const conflicts: Conflict[] = [];
  const noteConflict = <V>(knob: string, scope: string, k: Knob<V>): void => {
    const people = k.claims.filter(c => c.overrideId);
    const w = k.winner;
    for (const c of people) if (w && c !== w && c.value !== w.value) conflicts.push({ knob, scope, winner: `${w.layer}=${String(w.value)}`, loser: `${c.layer}=${String(c.value)} (${c.overrideId})` });
  };

  // ── phase (guardian state ⊕ mode overrides) ──
  const phaseNames = new Set(['normal', ...(pack?.phases.map(p => p.name) ?? [])]);
  const phaseClaims: Claim<string>[] = [];
  if (state && !stateStale && phaseNames.has(state.phase)) phaseClaims.push({ value: state.phase, layer: 'GUARDIAN', why: `guardian 연료관 evaluated ${state.phase} since ${state.phaseSince}`, at: state.at });
  else if (state && !stateStale) warnings.push(`guardian phase ${state.phase} is not in the pack — normal`);
  for (const o of active) {
    const m = /^mode:(.+)$/u.exec(o.action);
    if (m && phaseNames.has(m[1]!)) phaseClaims.push(overrideClaim(o, m[1]!));
  }
  // A level action `mode:<phase>` is a phase claim too (rank level — the guardian's evaluated phase and people win).
  for (const [provider, pp] of Object.entries(pack?.providers ?? {})) for (const account of Object.keys(pp.accounts)) {
    for (const res of [`${provider}:${account}`, `${provider}:${account}:credits`]) {
      const lv = levelOf(res);
      const acts = res.endsWith(':credits') ? pack!.levels.creditActions[lv] : pack!.levels.actions[lv];
      for (const a of acts ?? []) {
        const m = /^mode:(.+)$/u.exec(a);
        if (m && phaseNames.has(m[1]!)) phaseClaims.push({ value: m[1]!, layer: 'level', why: `level ${lv} on ${res} → ${a}` });
      }
    }
  }
  const phaseKnob = pick(phaseClaims, 'normal');
  noteConflict('phase', '*', phaseKnob);
  const phaseRule = pack?.phases.find(p => p.name === phaseKnob.value) ?? null;
  const phaseWhy = (what: string) => `phase ${phaseKnob.value}${phaseRule?.why ? ` (${phaseRule.why})` : ''} ${what}`;

  // ── accounts ──
  const accounts: AccountDecision[] = [];
  const route: Record<string, string[]> = {};
  const creditRoute: Record<string, { order: string; accounts: string[] }> = {};
  for (const [provider, pp] of Object.entries(pack?.providers ?? {})) {
    const rows: AccountDecision[] = [];
    for (const account of pp.order.length ? pp.order : Object.keys(pp.accounts)) {
      const ap = pp.accounts[account]!;
      const id = `${provider}:${account}`;
      const level = levelOf(id);
      const creditLevel = levelOf(`${id}:credits`);
      const levelActs = pack!.levels.actions[level] ?? [];
      const creditActs = pack!.levels.creditActions[creditLevel] ?? [];
      const lvlWhy = (a: string) => `level ${level} on ${id}${stateStale ? ' (guardian state stale — unknown)' : state?.levels[id]?.remainingPercent != null ? ` (remaining ${state.levels[id]!.remainingPercent}%)` : ''} → ${a}`;
      // credits
      // The layer that stated it ([pack] product default · [overlay] this HQ's choice) is named in the chain.
      const credSrc = loaded.leafSources[`providers.${provider}.accounts.${account}.credits`] ?? 'pack';
      const baseCredits = ap.credits === 'until_reset' ? level === 'L3' : ap.credits;
      const untilWhy = ap.credits !== 'until_reset' ? '' : level === 'L3'
        ? ' — subscription exhausted (L3): credits ON until it resets' : ` — subscription not exhausted (${level}): subscription only`;
      const cc: Claim<boolean>[] = [{ value: baseCredits, layer: 'pack', why: `[${credSrc}] providers.${provider}.accounts.${account}.credits=${ap.credits}${untilWhy}` }];
      if (phaseRule?.set.credits && id in phaseRule.set.credits) cc.push({ value: phaseRule.set.credits[id]!, layer: 'phase', why: phaseWhy(`sets credits ${phaseRule.set.credits[id] ? 'ON' : 'OFF'}`) });
      for (const a of levelActs) if (a === 'credits_deny' || a === 'credits_allow') cc.push({ value: a === 'credits_allow', layer: 'level', why: lvlWhy(a) });
      for (const a of creditActs) {
        if (a === 'credits_deny') cc.push({ value: false, layer: 'safety', why: `safety: credit level ${creditLevel} on ${id}:credits (${creditLevel === 'L3' ? `balance ≤ floor ${ap.creditFloor ?? '-'}` : `today ≥ daily budget ${ap.dailyCreditBudget ?? '-'}`}) → credits_deny` });
        else if (a === 'credits_allow') cc.push({ value: true, layer: 'level', why: `credit level ${creditLevel} on ${id}:credits → credits_allow` });
      }
      for (const o of active) if ((o.action === 'credits_deny' || o.action === 'credits_allow') && scopeMatches(o.scope, id, 'credits')) cc.push(overrideClaim(o, o.action === 'credits_allow'));
      const credits = pick(cc, false);
      noteConflict('credits', id, credits);
      // skip · demote · tier_down
      const flag = (act: 'skip' | 'demote' | 'tier_down'): Knob<boolean> => {
        const c: Claim<boolean>[] = [];
        if (levelActs.includes(act)) c.push({ value: true, layer: 'level', why: lvlWhy(act) });
        if (act === 'demote' && input.pace?.[id]?.state === 'hot') c.push({ value: true, layer: 'level', why: `mix.yaml pacing: ${input.pace[id]!.why} → demote` });
        if (act === 'skip' && phaseRule?.set.skip?.includes(id)) c.push({ value: true, layer: 'phase', why: phaseWhy('skips it') });
        for (const o of active) if (o.action === act && scopeMatches(o.scope, id, 'routing')) c.push(overrideClaim(o, true));
        return pick(c, false);
      };
      const skip = flag('skip');
      const demote = flag('demote');
      const tierDown = flag('tier_down');
      const routable = !skip.value || credits.value;
      // Skipped = its subscription window is off: rotate away at once (0 %); credits, when allowed, are the only path left.
      const sample = state?.credits?.[`${id}:credits`];
      rows.push({ id, provider, account, capPercent: ap.capPercent, level, creditLevel, credits, skip, demote, tierDown, routable, subscriptionRoutable: !skip.value, rotateAtPercent: skip.value ? 0 : ap.capPercent ?? 100, uses: ap.uses,
        pay: ap.pay ?? {}, creditFloor: ap.creditFloor, dailyCreditBudget: ap.dailyCreditBudget,
        creditBalance: typeof sample?.balance === 'number' && !sample.key ? sample.balance : null, creditSpentToday: typeof sample?.spent === 'number' ? sample.spent : null });
    }
    if (!rows.length) continue;
    const LR = (l: Level) => ['L0', 'L1', 'L2', 'L3'].indexOf(l);
    // Demoted accounts go after every non-demoted one (whatever their level), and among themselves by level.
    // LLM-SUBSCRIPTION-PACING: among the same key, a cold window first, then the lowest pace (unknown pace keeps the pack order).
    const paceKey = (r: AccountDecision): number => { const p = input.pace?.[r.id]; return p?.state === 'cold' ? -1 : p?.pace ?? Number.POSITIVE_INFINITY; };
    route[provider] = rows.map((r, i) => ({ r, i, key: r.demote.value ? 1 + LR(r.level) : 0, pk: paceKey(r) }))
      .sort((a, b) => a.key - b.key || (a.pk === b.pk ? 0 : a.pk === Number.POSITIVE_INFINITY ? 1 : b.pk === Number.POSITIVE_INFINITY ? -1 : a.pk - b.pk) || a.i - b.i)
      .filter(x => x.r.routable).map(x => x.r.account);
    const balanceOf = (id: string): number | null => state?.credits?.[`${id}:credits`]?.balance ?? null;
    const spenders = rows.map((r, i) => ({ r, i, b: balanceOf(r.id) })).filter(x => x.r.credits.value && x.r.routable);
    if (pp.creditOrder === 'by_balance_desc') spenders.sort((x, y) => (y.b ?? -1) - (x.b ?? -1) || x.i - y.i);
    creditRoute[provider] = { order: pp.creditOrder, accounts: spenders.map(x => x.r.account) };
    accounts.push(...rows);
  }

  // ── fallback index · implementation ──
  const fc: Claim<number>[] = [{ value: 0, layer: 'pack', why: 'pack fallback chain from its first step' }];
  if (phaseRule?.set.fallbackIndex !== undefined) fc.push({ value: phaseRule.set.fallbackIndex, layer: 'phase', why: phaseWhy(`starts the fallback chain at step ${phaseRule.set.fallbackIndex}`) });
  for (const a of accounts) for (const act of pack!.levels.actions[a.level] ?? []) {
    const m = /^fallback:(\d+)$/u.exec(act); if (m) fc.push({ value: Number(m[1]), layer: 'level', why: `level ${a.level} on ${a.id} → ${act}` });
  }
  for (const o of active) { const m = /^fallback:(\d+)$/u.exec(o.action); if (m) fc.push(overrideClaim(o, Number(m[1]))); }
  const fallbackIndex = pick(fc, 0);
  noteConflict('fallbackIndex', '*', fallbackIndex);
  const ic: Claim<'normal' | 'throttled'>[] = [{ value: 'normal', layer: 'pack', why: 'pack: implementation normal' }];
  if (phaseRule?.set.implementation) ic.push({ value: phaseRule.set.implementation, layer: 'phase', why: phaseWhy(`implementation ${phaseRule.set.implementation}`) });
  const implementation = pick(ic, 'normal');
  const steps = pack?.fallback ?? [];
  const chain = steps.slice(Math.min(fallbackIndex.value, Math.max(0, steps.length - 1)));
  // The YAML states the order (and the index where a phase starts it) — nothing is inserted. The codex-credits step is
  // dropped only while no codex account may spend credits (then it could never run).
  const anyCredits = accounts.some(a => a.provider === 'openai-codex' && a.credits.value && a.routable);
  const fallback = anyCredits ? chain : chain.filter(s => s !== 'codex-credits');

  return {
    pack: PACK_NAME, revision: loaded.revision,
    // since = when the WINNING claim started: the guardian's phaseSince, or the override's time when a person's mode won.
    phase: { ...phaseKnob, since: phaseKnob.winner?.layer === 'GUARDIAN' ? state?.phaseSince ?? null : phaseKnob.winner?.at ?? null, pending: stateStale ? null : state?.pendingPhase ?? null },
    fallbackIndex, implementation, accounts, route, creditRoute, fallback,
    grokWeeklyCapPercent: pack?.providers.grok?.weeklyCapPercent ?? null,
    fallbackModel: pack?.providers.openrouter?.fallbackModel ?? null,
    overrides: { active, expired }, conflicts,
    stateAt: state?.at ?? null, stateStale, decidedAt: now.toISOString(), ledgerReadAt: input.ledgerReadAt ?? null, warnings,
  };
}

/** Pure: is the guardian state older than `maxMin` (an unparsable `at` counts as stale)? null = fresh, or no state at all. */
export function staleOf(state: Pick<LlmStateEvent, 'at'> | null, maxMin: number, now: Date): { ageMin: number | null; maxMin: number } | null {
  if (!state) return null;
  const age = (now.getTime() - Date.parse(state.at)) / 60_000;
  return age <= maxMin ? null : { ageMin: Number.isFinite(age) ? Math.round(age) : null, maxMin };
}

// ── per-use payment (AUTHORING-PAYS-CREDITS) ──

/** How one call of `use` on `provider` pays now.
 *  - `policy`  — no account states a payment for this use: the ordinary rule (subscription rotation, then credits as today).
 *  - `credit`  — pin `account` for this call: its subscription window is full (level L3), so the server bills paid credits.
 *  - `exhausted` — the use pays by credits only and no account can right now (window not full · safety budget/floor ·
 *                an override denies credits): the caller goes to its own fallback — NEVER back to a subscription window. */
export type UsePaymentRoute =
  | { readonly route: 'policy'; readonly use: LlmUse; readonly provider: string; readonly why: string }
  | { readonly route: 'credit'; readonly use: LlmUse; readonly provider: string; readonly account: string; readonly order: readonly string[]; readonly skipped: readonly { readonly account: string; readonly why: string }[]; readonly why: string }
  | { readonly route: 'exhausted'; readonly use: LlmUse; readonly provider: string; readonly skipped: readonly { readonly account: string; readonly why: string }[]; readonly why: string };

const DENY_LAYERS: ReadonlySet<ClaimLayer> = new Set(['CEO', 'safety', 'OP', 'RES', 'GUARDIAN']);

/** Pure. `expiries` = the day each account's credits expire (YYYY-MM-DD · from the llm policy's credits.grants) — the account
 *  whose credits expire first pays first, then the most credit left (the guardian's balance sample), then the pack order. */
export function decideUsePayment(d: LlmAccountDecision, input: { provider: string; use: LlmUse; expiries?: Readonly<Record<string, string | null | undefined>> }): UsePaymentRoute {
  const { provider, use } = input;
  const rows = d.accounts.filter(a => a.provider === provider && a.pay[use] === 'credits_first');
  if (!rows.length) return { route: 'policy', use, provider, why: `no ${provider} account states uses.${use}: credits_first — ordinary rule` };
  const skipped: { account: string; why: string }[] = [];
  const ok: { a: AccountDecision; i: number }[] = [];
  rows.forEach((a, i) => {
    if (a.uses[use] === false) return void skipped.push({ account: a.account, why: `never for ${use}` });
    if (a.level !== 'L3') return void skipped.push({ account: a.account, why: `subscription window not full (level ${a.level}) — a call here would spend the subscription` });
    const deny = a.credits.claims.find(c => c.value === false && DENY_LAYERS.has(c.layer));
    if (deny) return void skipped.push({ account: a.account, why: `credits denied by ${deny.layer}: ${deny.why}` });
    // Money: a safety limit that cannot be checked (no guardian sample) does not pass — fail-closed.
    if (a.creditFloor !== null && a.creditBalance === null) return void skipped.push({ account: a.account, why: 'no credit balance sample — floor cannot be checked' });
    if (a.dailyCreditBudget !== null && a.creditSpentToday === null) return void skipped.push({ account: a.account, why: 'no spent-today sample — daily budget cannot be checked' });
    if (a.creditFloor !== null && a.creditBalance !== null && a.creditBalance <= a.creditFloor) return void skipped.push({ account: a.account, why: `credit balance ${a.creditBalance} ≤ floor ${a.creditFloor}` });
    if (a.dailyCreditBudget !== null && a.creditSpentToday !== null && a.creditSpentToday >= a.dailyCreditBudget) return void skipped.push({ account: a.account, why: `credits spent today ${a.creditSpentToday} ≥ daily budget ${a.dailyCreditBudget}` });
    ok.push({ a, i });
  });
  const exp = (name: string): string => { const e = input.expiries?.[name]; return typeof e === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(e) ? e : '9999-12-31'; };
  ok.sort((x, y) => exp(x.a.account).localeCompare(exp(y.a.account)) || (y.a.creditBalance ?? -1) - (x.a.creditBalance ?? -1) || x.i - y.i);
  const first = ok[0];
  if (!first) return { route: 'exhausted', use, provider, skipped, why: `${use} pays by credits only and no ${provider} account can now (${skipped.map(s => `${s.account}: ${s.why}`).join(' · ')})` };
  const e = input.expiries?.[first.a.account];
  return {
    route: 'credit', use, provider, account: first.a.account, order: ok.map(x => x.a.account), skipped,
    why: `${use} pays credits on ${first.a.account} (window full · balance ${first.a.creditBalance ?? '?'}${e ? ` · expires ${e}` : ''})`,
  };
}

// ── explain ──

const onOff = (v: unknown) => (typeof v === 'boolean' ? (v ? 'ON' : 'OFF') : String(v));
function knobLine<V>(name: string, k: Knob<V>): string {
  if (!k.winner) return `${name} ${onOff(k.value)} (no rule)`;
  const losers = k.claims.slice(1).map(c => `✗ ${c.layer} ${onOff(c.value)}: ${c.why}`);
  return `${name} ${onOff(k.value)} because ${k.winner.why}${losers.length ? `\n      ${losers.join('\n      ')}` : ''}`;
}

/** Human chain — «credits OFF because override by 대표 until 06:00 · level L2 on team». */
export function explainLines(d: LlmAccountDecision, account?: string): string[] {
  const L: string[] = [];
  L.push(`${d.pack} rev ${d.revision ?? '(no pack — legacy config keys)'} · decided ${d.decidedAt}${d.stateAt ? ` · guardian state ${d.stateAt}` : ' · no guardian state yet (all L0 · normal)'}${d.stateStale ? ` · ⚠ STALE ${d.stateStale.ageMin ?? '?'} min > ${d.stateStale.maxMin} — unknown: subscription first, its phase not applied` : ''}${d.ledgerReadAt ? ` · overrides as of ${d.ledgerReadAt} (another process's change shows within ${LEDGER_TTL_MS / 1000}s)` : ''}`);
  L.push(knobLine('phase', d.phase) + (d.phase.pending ? `\n      ⏳ ${d.phase.pending} wanted by the rules — waits for the CEO (requires_ceo)` : ''));
  L.push(knobLine('fallback index', d.fallbackIndex) + ` → chain ${d.fallback.join(' → ') || '-'}`);
  L.push(knobLine('implementation', d.implementation));
  for (const a of d.accounts) {
    if (account && a.account !== account && a.id !== account) continue;
    const denied = Object.entries(a.uses).filter(([, v]) => !v).map(([u]) => u);
    L.push(`${a.id} · level ${a.level} · credit level ${a.creditLevel} · ${a.capPercent === null ? 'no subscription window (prepaid)' : `cap ${a.capPercent}% → rotate at ${a.rotateAtPercent}%`} · ${a.subscriptionRoutable ? 'subscription routable' : a.routable ? 'credits path only' : 'NOT routable'}${denied.length ? ` · never for ${denied.join(', ')}` : ''}${Object.entries(a.pay ?? {}).map(([u, p]) => ` · ${u} pays ${p}`).join('')}`);
    for (const [n, k] of [['credits', a.credits], ['skip', a.skip], ['demote', a.demote], ['tier down', a.tierDown]] as const) if (n === 'credits' || k.winner) L.push(`  ${knobLine(n, k)}`);
  }
  for (const [p, r] of Object.entries(d.route)) L.push(`route ${p}: ${r.join(' → ') || '(none — fallback chain)'}`);
  for (const [p, c] of Object.entries(d.creditRoute)) L.push(`credit route ${p} (${c.order}): ${c.accounts.join(' → ') || '(no account may spend credits now)'}`);
  for (const o of d.overrides.active) L.push(`override ${o.id} ${o.by} ${o.scope} ${o.action} until ${o.until}${o.untilEvent ? ` | ${o.untilEvent}` : ''} — ${o.why}`);
  for (const c of d.conflicts) L.push(`⚠ conflict ${c.knob} ${c.scope}: ${c.winner} beats ${c.loser}`);
  for (const w of d.warnings) L.push(`⚠ ${w}`);
  return L;
}

// ── live reads ──

export const LEDGER_TTL_MS = 30_000;
let ledgerCache: { path: string; at: number; events: LlmPolicyLedgerEvent[] } | null = null;
let ledgerReadAt: string | null = null;

/** The ledger's LLM policy events (cached 30 s; a write by this process drops the cache). Never throws. */
export function readLocalLlmPolicyEvents(now = Date.now(), maxAgeMs = LEDGER_TTL_MS): { events: LlmPolicyLedgerEvent[]; warning: string | null } {
  try {
    const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    const path = process.env.RESOURCE_FACTS_LEDGER?.trim() || r.resourceLedgerPath();
    if (ledgerCache?.path === path && now - ledgerCache.at < Math.min(maxAgeMs, LEDGER_TTL_MS) && now >= ledgerCache.at) return { events: ledgerCache.events, warning: null };
    if (!existsSync(path)) {
      // Never there = nothing set. Gone after a good read = a fault: keep the last good overrides (a CEO deny must not vanish).
      if (ledgerCache?.path === path && ledgerCache.events.length) return { events: ledgerCache.events, warning: `ledger ${path} disappeared — overrides/levels from the last good read` };
      ledgerCache = { path, at: now, events: [] }; ledgerReadAt = new Date(now).toISOString();
      return { events: [], warning: null };
    }
    // LEDGER-KIND-READER: a chat child lives for hours and needs only these rows, so the rest of the ledger is not kept
    const { readResourceLedgerKinds } = require('../../resource-ledger/kind-reader.js') as typeof import('../../resource-ledger/kind-reader.js');
    const events: LlmPolicyLedgerEvent[] = [...readResourceLedgerKinds(['llm-override', 'llm-state'], path)];
    ledgerCache = { path, at: now, events }; ledgerReadAt = new Date(now).toISOString();
    return { events, warning: null };
  } catch (e) {
    return { events: ledgerCache?.events ?? [], warning: `ledger unreadable (${String(e).slice(0, 80)}) — overrides/levels from the last good read` };
  }
}
export function resetLlmDecisionCache(): void { ledgerCache = null; }

export const latestState = (events: readonly LlmPolicyLedgerEvent[]): LlmStateEvent | null =>
  [...events].reverse().find((e): e is LlmStateEvent => e.event === 'llm-state') ?? null;

/** Remote hands keep their local overrides and replace all local guardian samples with HQ's snapshot. Where HQ's own answer is not
 *  at hand (a host without the relay door, or the door is down), the bundle HQ last sent speaks for it (HQ-POLICY-REACH). */
export function readLlmPolicyEvents(now = Date.now(), maxAgeMs = LEDGER_TTL_MS): ReturnType<typeof readLocalLlmPolicyEvents> & { hqStateUnavailable?: boolean; hqPolicy?: ReachedPolicy['status'] } {
  const own = readLocalLlmPolicyEvents(now, maxAgeMs);
  const hq = remoteHandHqEln();
  const remote = hq ? readHqGuardianState(hq) : null;
  const reached = remote?.overrides ? null : readReachedPolicy(now);
  // HQ's rows go last: a clear written on this host does not lift what HQ set.
  const local = reached?.overrides.length ? { ...own, events: [...own.events, ...reached.overrides] } : own;
  const hqPolicy = reached ? { hqPolicy: reached.status } : {};
  if (!remote) return { ...local, ...hqPolicy };
  const events = [...local.events.filter(e => e.event !== 'llm-state'), ...(remote.overrides ?? [])];
  return {
    events: remote.state ? [...events, remote.state] : events,
    warning: [local.warning, remote.warning].filter(Boolean).join(' · ') || null,
    hqStateUnavailable: remote.warning !== null, ...hqPolicy,
  };
}

/** The decision now (live pack ⊕ ledger). `consumer` records which revision that consumer applied. */
export function llmAccountDecision(consumer?: string, now = new Date()): LlmAccountDecision {
  const loaded = loadLlmAccountPack();
  const { events, warning, hqStateUnavailable } = readLlmPolicyEvents(now.getTime());
  const remote = hqStateUnavailable !== undefined;
  let pace: DecideInput['pace'];
  try { pace = (require('./llm-mix.js') as typeof import('./llm-mix.js')).livePaceById(now.getTime()); } catch (error) {
    if (remote && !hqStateUnavailable) throw error;
  }
  const d = decideLlmAccounts({ loaded, state: latestState(events), events, now, ...(ledgerReadAt ? { ledgerReadAt } : {}), ...(pace && Object.keys(pace).length ? { pace } : {}) });
  const out = warning ? { ...d, warnings: [...d.warnings, warning] } : d;
  if (consumer) reportApplied(consumer, out.revision, out.phase.value, now, loaded.changedAtMs);
  // GUARDIAN-STATE-STALE-CREDITS: every live consumer is a second detector of a frozen guardian (independent of its pulse) —
  // one debug row ⊕ one incident merge per process per 10 min (src/kit/resource-facts/llm-state-watch.ts). Never throws.
  if (out.stateStale && !remote) {
    try { (require('./llm-state-watch.js') as typeof import('./llm-state-watch.js')).reportStaleFromConsumer({ stale: true, ageMin: out.stateStale.ageMin, maxMin: out.stateStale.maxMin, at: out.stateAt }, now); } catch { /* observation only */ }
  }
  return out;
}

// ── applied revisions (heartbeat per consumer) · stale consumers ──

export interface AppliedReport { readonly consumer: string; readonly revision: string | null; readonly phase: string; readonly at: string; readonly host: string; readonly pid: number }
export const appliedDir = (): string => join(elanousStateRoot(), 'resource-facts', 'applied');
const APPLIED_BEAT_MS = 5 * 60_000;
const lastBeat = new Map<string, { revision: string | null; phase: string; at: number }>();

/** Record that `consumer` decided with `revision` (written when the revision/phase changes, else at most every 5 min). */
export function reportApplied(consumer: string, revision: string | null, phase: string, now = new Date(), changedAtMs = 0): void {
  const prev = lastBeat.get(consumer);
  // Dedupe — except right after a change on disk: the first decision after it is written at once, so a consumer still
  // deciding with an old revision shows as stale within the grace, not 5 min later.
  if (prev && prev.revision === revision && prev.phase === phase && now.getTime() - prev.at < APPLIED_BEAT_MS && changedAtMs <= prev.at) return;
  try {
    const dir = appliedDir();
    mkdirSync(dir, { recursive: true });
    // One file per consumer PER PROCESS (host · pid): two processes of one consumer never overwrite each other's report.
    const safeName = (v: string) => v.replace(/[^a-z0-9._-]/giu, '_');
    const file = join(dir, `${safeName(consumer)}@${safeName(hostname())}-${process.pid}.json`);
    if (!pruned) { pruned = true; pruneApplied(dir, now.getTime()); }
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ consumer, revision, phase, at: now.toISOString(), host: hostname(), pid: process.pid } satisfies AppliedReport));
    renameSync(tmp, file);
    lastBeat.set(consumer, { revision, phase, at: now.getTime() }); // only after the write — a failed write retries next decision
  } catch (e) { try { debug.log('llm-policy', 'applied-report-failed', { consumer, error: String(e).slice(0, 120) }, { level: 'warn' }); } catch { /* */ } }
}
export function resetAppliedBeats(): void { lastBeat.clear(); pruned = false; }
let pruned = false;
/** Reports older than a day belong to processes long gone — dropped once per process, on its first write. */
export const APPLIED_KEEP_MS = 24 * 3_600_000;
function pruneApplied(dir: string, nowMs: number): void {
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try { if (nowMs - statSync(join(dir, f)).mtimeMs > APPLIED_KEEP_MS) rmSync(join(dir, f), { force: true }); } catch { /* */ }
    }
  } catch { /* */ }
}

export function readAppliedReports(dir = appliedDir()): AppliedReport[] {
  try {
    return readdirSync(dir).filter(f => f.endsWith('.json')).flatMap(f => {
      try { const j = JSON.parse(readFileSync(join(dir, f), 'utf8')) as AppliedReport; return typeof j.consumer === 'string' && typeof j.at === 'string' ? [j] : []; } catch { return []; }
    });
  } catch { return []; }
}

export interface ConsumerVerdict { readonly consumer: string; readonly status: 'current' | 'idle' | 'stale'; readonly why: string; readonly report: AppliedReport }
/** Pure: stale = reported an OLD revision after the new one was on disk for longer than the read TTL (it decided from a
 *  copy); idle = last reported before the change (it has not decided since — it will read the new one next time). */
export function judgeConsumers(reports: readonly AppliedReport[], current: { revision: string | null; changedAtMs: number }, graceMs = LEDGER_TTL_MS): ConsumerVerdict[] {
  return reports.map(r => {
    if (r.revision === current.revision) return { consumer: r.consumer, status: 'current', why: `rev ${r.revision} at ${r.at}`, report: r };
    const at = Date.parse(r.at);
    if (at > current.changedAtMs + graceMs) return { consumer: r.consumer, status: 'stale', why: `decided with rev ${r.revision} at ${r.at}, ${Math.round((at - current.changedAtMs) / 1000)}s after rev ${current.revision} was on disk (${r.host} pid ${r.pid})`, report: r };
    return { consumer: r.consumer, status: 'idle', why: `last decided ${r.at} (rev ${r.revision}) — before the change; picks rev ${current.revision} on its next decision`, report: r };
  });
}
export function staleConsumers(): ConsumerVerdict[] {
  const loaded = loadLlmAccountPack();
  return judgeConsumers(readAppliedReports(), { revision: loaded.revision, changedAtMs: loaded.changedAtMs }).filter(v => v.status === 'stale');
}

// ── consumer accessors (undefined = no pack → the caller keeps its legacy config path) ──

const safe = <T>(fn: () => T): T | undefined => { try { return fn(); } catch { return undefined; } };

/** Accounts of `provider` allowed to spend credits now. */
export function decidedCreditAccounts(provider: string, consumer = 'codex-credit-accounts'): string[] | undefined {
  return safe(() => { const d = llmAccountDecision(consumer); return d.revision ? d.accounts.filter(a => a.provider === provider && a.credits.value && a.routable).map(a => a.account) : undefined; });
}
/** codex quota policy implied by the decision: any codex account may spend credits → `credits`, else `fallback`. */
export function decidedCodexQuotaPolicy(consumer = 'codex-rotation'): 'credits' | 'fallback' | undefined {
  return safe(() => { const d = llmAccountDecision(consumer); if (!d.revision) return undefined; return d.accounts.some(a => a.provider === 'openai-codex' && a.credits.value && a.routable) ? 'credits' : 'fallback'; });
}
/** Effective rotate-away thresholds per codex account. */
export function decidedRotationThresholds(consumer = 'codex-rotation'): Record<string, number> | undefined {
  return safe(() => { const d = llmAccountDecision(consumer); if (!d.revision) return undefined; const rows = d.accounts.filter(a => a.provider === 'openai-codex'); return rows.length ? Object.fromEntries(rows.map(a => [a.account, a.rotateAtPercent])) : undefined; });
}
/** Effective route order of a provider's accounts. */
export function decidedAccountOrder(provider: string, consumer = 'codex-rotation'): string[] | undefined {
  // A valid pack answers even when nothing is routable ([]) — only «no pack» falls back to the config order.
  return safe(() => { const d = llmAccountDecision(consumer); if (!d.revision) return undefined; return [...(d.route[provider] ?? [])]; });
}
export function decidedGrokWeeklyCap(consumer = 'grok-cap'): number | undefined {
  return safe(() => { const d = llmAccountDecision(consumer); return d.revision && d.grokWeeklyCapPercent !== null ? d.grokWeeklyCapPercent : undefined; });
}
/** The fallback chain (fallback index applied). */
export function decidedFallbackChain(consumer = 'fallback-chain'): string[] | undefined {
  // A valid policy that leaves nothing (every step off) answers [] — only «no pack» answers undefined (legacy path).
  return safe(() => { const d = llmAccountDecision(consumer); return d.revision ? [...d.fallback] : undefined; });
}
export function decidedFallbackModel(consumer = 'fallback-chain'): string | undefined {
  return safe(() => { const d = llmAccountDecision(consumer); return d.revision && d.fallbackModel ? d.fallbackModel : undefined; });
}
/** One model tier down for new cells on `provider`: every routable account of it says tier_down → the reason, else null. */
export function decidedProviderTierDown(provider: string, consumer = 'model-by-difficulty'): string | null {
  return safe(() => {
    const d = llmAccountDecision(consumer);
    const rows = d.accounts.filter(a => a.provider === provider && a.routable);
    return rows.length && rows.every(a => a.tierDown.value) ? rows.map(a => a.tierDown.winner?.why ?? a.id).join(' · ') : null;
  }) ?? null;
}
/** What a Pod snapshot carries: the revision and phase the host decided with. */
export function decidedSnapshotStamp(consumer = 'pod-snapshot'): { revision: string | null; phase: string } {
  return safe(() => { const d = llmAccountDecision(consumer); return { revision: d.revision, phase: d.phase.value }; }) ?? { revision: null, phase: 'normal' };
}

/** LLM-POLICY-POD-SNAPSHOT: effective host account-routing decision carried into a Pod config snapshot
 *  so Pod children follow host demotions, skips, rotation thresholds, and credits without reading an image pack copy. */
export interface DecidedPodAccountPolicy {
  readonly revision: string | null;
  readonly phase: string;
  readonly routeOrder: readonly string[];
  readonly rotateAtPercent: Readonly<Record<string, number>>;
  readonly skipped: readonly string[];
  readonly creditAccounts: readonly string[];
  readonly quotaPolicy: 'credits' | 'fallback';
}

/** Pure projection from `decideLlmAccounts` output into the Pod snapshot payload. */
export function podAccountPolicyFromDecision(d: LlmAccountDecision): DecidedPodAccountPolicy {
  const codexRows = d.accounts.filter(a => a.provider === 'openai-codex');
  const rotateAtPercent: Record<string, number> = {};
  for (const row of [...codexRows].sort((a, b) => a.account.localeCompare(b.account))) {
    rotateAtPercent[row.account] = row.rotateAtPercent;
  }
  const skipped = codexRows.filter(a => a.skip.value).map(a => a.account).sort();
  const creditAccounts = codexRows.filter(a => a.credits.value && a.routable).map(a => a.account);
  const quotaPolicy: 'credits' | 'fallback' = creditAccounts.length > 0 ? 'credits' : 'fallback';
  return {
    revision: d.revision,
    phase: d.phase.value,
    routeOrder: [...(d.route['openai-codex'] ?? [])],
    rotateAtPercent,
    skipped,
    creditAccounts,
    quotaPolicy,
  };
}

/** Host-side accessor for Pod config snapshot: returns undefined when no policy pack is active. */
export function decidedPodAccountPolicy(consumer = 'pod-snapshot'): DecidedPodAccountPolicy | undefined {
  return safe(() => {
    const d = llmAccountDecision(consumer);
    if (!d.revision) return undefined;
    return podAccountPolicyFromDecision(d);
  });
}
