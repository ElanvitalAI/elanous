// kit/brain-door/door — the ONE door every consumer asks for a brain (GUARDIAN-BRAIN-ROUTER · 대표 12-04 06:48 «훨씬 더 스마트한
// 브레인 · 구독 잔량 확인 및 로테이션 등 스마트 라우팅» ⊕ «함대가 LLM 문제까지 크게 고민 없이»).
//
// S: an Elan, a fleet child, a hand and a reviewer each walked their own chain and learned that a brain could not think only by
//    failing on it — again and again (KD organ run, aws2, 12-03: agy not signed in · Claude at its limit until 12-09).
// C: the facts existed (usage windows · caps · pace · route health · sign-in) but not per host, and failures were not fed back.
// Q: given the consumer's own ordered chain, which brain can think on THIS host now, which window should pay, and why not the rest?
// A: `brainFor` (pure · LLM-free): candidates (the consumer's chain — never invented here) → filters (tried in this run · not
//    signed in on the host · held by a failure of its class · window at cap · account policy veto) → order (billing: subscription
//    before credit · inside one rotation group (same provider ⊕ model, different accounts) the window that should be spent first:
//    mix.yaml pace state, then the soonest reset). The first survivor wins; none = a refusal with every reason, flagged all-out.
//    `classifyBrainError` turns a failure text into its hold class (policy patterns first — «tool unavailable» / «no artifact» are
//    failures — then the router's classifier) and its reset time.
//
// 세 얼굴: 관측 = the choice carries `skipped` (every candidate with its reason) ⊕ `why` · 판단 근거 = brain-door.yaml ⊕ the facts
//          passed in (ledger book · usage snapshot · caps · pace · veto · route health) · 수복과 인계 = a failure re-asked with the
//          error moves to the next brain (failover cap per run) · all-out → the live layer raises one card.
import { classifyFailure } from '../../llm-route/router.js';
import { parseResetAt } from '../../llm/quota-reset.js';
import { cellKey, type BrainBook, type BrainCell } from './ledger.js';
import { curveFactorFor, loadMix, type MixPolicy } from '../resource-facts/llm-mix.js';
import type { BrainDoorPolicy, HoldClass, PaceOrderState } from './policy.js';

export type Billing = 'subscription' | 'credit';
export interface BrainCandidate {
  /** Route id (LLM catalog or router route). */
  readonly id: string;
  /** Usage-snapshot provider that pays (codex · claude · agy · grok · zai · openrouter). */
  readonly provider: string;
  /** Accounts the route draws from ([] = the provider as a whole — the fullest window counts). */
  readonly accounts: readonly string[];
  readonly billing: Billing;
  readonly model: string;
  /** Sign-in check that says whether this brain can think on a host (null = none — native OAuth / key). */
  readonly signin: 'claude' | 'agy' | null;
}
export interface UsageRowIn { readonly provider: string; readonly account: string; readonly usedPercent: number | null; readonly resetsAt?: number; readonly leftUsd?: number; readonly status: string }
export interface DoorFacts {
  /** LLM-CURVE-BYPASS-PATHS: the usage-curve policy (absent = live mix.yaml · null = no curve). */
  readonly curvePolicy?: Pick<MixPolicy, 'usageCurve' | 'payers'> | null;
  readonly book: BrainBook;
  readonly usage: readonly UsageRowIn[];
  /** `<usage provider>:<account>` → cap % (accounts.yaml subscription_cap_percent · null = prepaid) — absent = defaultCapPct. */
  readonly caps: Readonly<Record<string, number | null>>;
  readonly defaultCapPct: number;
  /** `<usage provider>:<account>` → pace state ⊕ window end (llm/mix.yaml pacing). */
  readonly pace: Readonly<Record<string, { readonly state: PaceOrderState; readonly endMs: number | null }>>;
  /** Account policy veto (credits budget · floor · skipped accounts) — a reason, or null. */
  veto?(c: BrainCandidate): string | null;
  /** The router's own route health for this id (llm-route-state.json) — a reason when down, or null. */
  routeDown?(id: string): string | null;
}
export interface Tried { readonly id: string; readonly error?: string }
export interface BrainAsk {
  readonly role: string;
  readonly host: string;
  readonly candidates: readonly BrainCandidate[];
  /** Brains this run already tried (in order) — the failover state the consumer carries. */
  readonly tried?: readonly Tried[];
  readonly nowMs: number;
}
export interface Skip { readonly id: string; readonly why: string }
export type BrainChoice =
  | { readonly ok: true; readonly role: string; readonly host: string; readonly id: string; readonly provider: string; readonly model: string;
      readonly billing: Billing; readonly account: string | null; readonly why: string; readonly skipped: readonly Skip[]; readonly failoverLeft: number }
  | { readonly ok: false; readonly role: string; readonly host: string; readonly refused: string; readonly skipped: readonly Skip[]; readonly allOut: boolean };

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z';

/** Pure: a failure text → hold class ⊕ reset time (policy patterns first, then the router classifier). */
export function classifyBrainError(text: string, policy: BrainDoorPolicy, now: Date): { class: HoldClass; resetAt: string | null } {
  let cls: HoldClass | null = null;
  if (policy.patterns.unknown?.some(r => r.test(text))) return { class: 'unknown', resetAt: null };
  for (const [c, res] of Object.entries(policy.patterns) as [HoldClass, RegExp[]][]) if (res.some(r => r.test(text))) { cls = c; break; }
  if (!cls) {
    const fallback = classifyFailure(text);
    // The router also recognizes generic quota vocabulary. Account holds require the policy's evidence patterns.
    cls = fallback === 'quota' ? 'unknown' : fallback;
  }
  // «not signed in» is a sign-in fault (host-scoped auth), even though the router reads it as auth too
  if (cls === 'unusable' && /not signed in|sign[ -]?in required|not logged in/iu.test(text)) cls = 'auth';
  const reset = cls === 'quota' || cls === 'overload' ? parseResetAt(text, now) ?? null : null;
  return { class: cls, resetAt: reset };
}

/** Pure: is this (provider, account) held on this host now, and why. */
export function holdOf(book: BrainBook, policy: BrainDoorPolicy, host: string, provider: string, account: string, nowMs: number): string | null {
  return holdsOf(book, policy, host, provider, account, nowMs)[0]?.reason ?? null;
}

/** Pure: EVERY live hold of (provider, account) on this host, newest first, with its class — holdOf is the first one's reason.
 *  REVIEW-ROUTE-HONORS-MIX (OP 12-17): a release must see an older non-quota hold under a newer quota one. */
export function holdsOf(book: BrainBook, policy: BrainDoorPolicy, host: string, provider: string, account: string, nowMs: number): { cls: string; reason: string }[] {
  const out: { cls: string; reason: string }[] = [];
  const accounts = account === '*' ? ['*'] : [account, '*'];
  const local: BrainCell[] = accounts.map(a => book.get(cellKey(host, provider, a))).filter((c): c is BrainCell => !!c);
  const anyHost: BrainCell[] = [...book.values()].filter(c => c.provider === provider && (account === '*' || accounts.includes(c.account)));
  const staleMs = policy.staleAfterMin * 60_000;
  const max = (xs: (string | null | undefined)[]) => Math.max(-Infinity, ...xs.map(x => (x ? Date.parse(x) : -Infinity)));
  const localOk = max(local.map(c => c.lastOkAt));
  const anyOk = max(anyHost.map(c => c.lastOkAt));
  // REVIEW-ROUTE-HONORS-MIX (OP 12-17 · #47115 r1 m2): for a QUOTA failure a provider-wide ('*') question counts only provider-wide
  // successes — a named account's room clears that account's question (and the account-less '*' quota row FOR it), never the provider
  // as a whole. Quota always ends (its reset or hold_min), so this never makes a '*' question wait forever; other classes keep «any ok».
  const anyStarOk = max(anyHost.filter(c => c.account === '*').map(c => c.lastOkAt));
  // sign-in: a fresh «not signed in» on this host with no newer success here
  for (const c of local) {
    if (!c.signin || c.signin.signedIn) continue;
    const at = Date.parse(c.signin.at);
    if (nowMs - at <= staleMs && at > localOk) out.push({ cls: 'signin', reason: `not signed in on ${host} (checked ${iso(at)})` });
  }
  const localSignedInAt = max(local.map(c => (c.signin?.signedIn ? c.signin.at : null)));
  const fails = [
    ...local.flatMap(c => c.failures.filter(f => policy.hostScoped.has(f.class as HoldClass)).map(f => ({ f, okAt: Math.max(localOk, f.class === 'auth' || f.class === 'expired' ? localSignedInAt : -Infinity), scope: host }))),
    // a '*' quota row needs a '*' success · a NAMED account's quota row is answered by that account's own success (#47115 r1c should)
    ...anyHost.flatMap(c => c.failures.filter(f => !policy.hostScoped.has(f.class as HoldClass)).map(f => ({ f,
      okAt: account === '*' && f.class === 'quota' ? (c.account === '*' ? anyStarOk : max(anyHost.filter(x => x.account === c.account).map(x => x.lastOkAt))) : anyOk, scope: 'account' }))),
  ].filter(({ f }) => {
    // Older ledger rows may already have recorded an observation error as quota.
    if (policy.holdMin[f.class as HoldClass] === 0) return false;
    const error = f.error;
    return !(f.class === 'quota' && error && policy.patterns.unknown?.some(r => r.test(error)));
  }).sort((a, b) => Date.parse(b.f.at) - Date.parse(a.f.at));
  for (const { f, okAt, scope } of fails) {
    const at = Date.parse(f.at);
    if (!(at > okAt)) continue;
    const cls = f.class as HoldClass;
    const recent = fails.filter(x => x.f.class === f.class && at - Date.parse(x.f.at) <= policy.flap.windowMin * 60_000 && Date.parse(x.f.at) <= at && Date.parse(x.f.at) > okAt).length;
    const base = policy.holdMin[cls] ?? null;
    let until: number;
    if (cls === 'quota' || cls === 'overload') {
      const r = f.resetAt ? Date.parse(f.resetAt) : NaN;
      until = Number.isFinite(r) ? r : at + (base ?? 0) * 60_000;
    } else if (base === null) until = Infinity;
    else until = at + base * 60_000 * (recent >= policy.flap.count ? 2 ** Math.min(policy.flap.maxDoublings, recent - policy.flap.count + 1) : 1);
    if (nowMs < until) {
      const err = f.error ? ` — ${f.error.slice(0, 120)}` : '';
      out.push({ cls, reason: `${cls} ${scope === 'account' ? 'on the account' : `on ${host}`} since ${iso(at)}${until === Infinity ? ' (until a sign-in or a success)' : ` until ${iso(until)}`}${err}` });
    }
  }
  return out;
}

/** Pure: the window verdict of a candidate's accounts — at cap → reason; else the pace sort key. */
function windowOf(c: BrainCandidate, facts: DoorFacts): { atCap: string | null; account: string | null; paceRank: number; endMs: number; order: readonly PaceOrderState[] } {
  const rows = facts.usage.filter(u => u.provider === c.provider && (c.accounts.length === 0 || c.accounts.includes(u.account)) && u.status === 'ok');
  for (const r of rows) {
    if (typeof r.leftUsd === 'number') { if (r.leftUsd <= 0) return { atCap: `${c.provider}:${r.account} balance empty`, account: r.account, paceRank: 0, endMs: Infinity, order: [] }; continue; }
    const key = `${c.provider}:${r.account}`;
    const cap = key in facts.caps ? facts.caps[key] : facts.defaultCapPct;
    if (cap !== null && cap !== undefined && r.usedPercent !== null && r.usedPercent >= cap) {
      return { atCap: `${key} ${r.usedPercent}% used ≥ cap ${cap}%${typeof r.resetsAt === 'number' ? ` (resets ${iso(r.resetsAt)})` : ''}`, account: r.account, paceRank: 0, endMs: Infinity, order: [] };
    }
    // LLM-CURVE-BYPASS-PATHS: the usage curve can turn a payer off below its fixed cap (claude · grok at 80 %).
    if (curveFactorFor(c.provider, r.usedPercent, facts.curvePolicy === undefined ? loadMix().policy : facts.curvePolicy) <= 0) {
      return { atCap: `${key} ${r.usedPercent}% used — usage curve ×0 (mix.yaml usage_curve)`, account: r.account, paceRank: 0, endMs: Infinity, order: [] };
    }
  }
  const account = c.accounts.length === 1 ? c.accounts[0]! : null;
  const p = account ? facts.pace[`${c.provider}:${account}`] : undefined;
  return { atCap: null, account, paceRank: -1, endMs: p?.endMs ?? Infinity, order: p ? [p.state] : ['unknown'] };
}

/** Pure: the brain for one ask. */
export function brainFor(ask: BrainAsk, facts: DoorFacts, policy: BrainDoorPolicy): BrainChoice {
  const { role, host, nowMs } = ask;
  const tried = ask.tried ?? [];
  const skipped: Skip[] = [];
  if (tried.length >= policy.failoverMaxPerRun) {
    return { ok: false, role, host, refused: `failover cap: ${tried.length} brains tried in this run (brain-door.yaml failover.max_per_run ${policy.failoverMaxPerRun}) — ${tried.map(t => `${t.id}${t.error ? `: ${t.error.slice(0, 80)}` : ''}`).join(' · ')}`, skipped, allOut: false };
  }
  const triedIds = new Set(tried.map(t => t.id));
  type Live = { c: BrainCandidate; idx: number; account: string | null; pace: number; endMs: number };
  const live: Live[] = [];
  ask.candidates.forEach((c, idx) => {
    if (triedIds.has(c.id)) { skipped.push({ id: c.id, why: 'already tried in this run' }); return; }
    const down = facts.routeDown?.(c.id) ?? null;
    if (down) { skipped.push({ id: c.id, why: `route health: ${down}` }); return; }
    const accts = c.accounts.length ? c.accounts : ['*'];
    const holds = accts.map(a => holdOf(facts.book, policy, host, c.provider, a, nowMs));
    // the route is held when every account it can draw from is held (one free account is enough)
    if (holds.every(Boolean)) { skipped.push({ id: c.id, why: holds[0]! }); return; }
    const w = windowOf(c, facts);
    if (w.atCap) { skipped.push({ id: c.id, why: w.atCap }); return; }
    const vetoed = facts.veto?.(c) ?? null;
    if (vetoed) { skipped.push({ id: c.id, why: `account policy: ${vetoed}` }); return; }
    const state = w.order[0] ?? 'unknown';
    const rank = policy.paceOrder.indexOf(state);
    live.push({ c, idx, account: w.account, pace: rank < 0 ? policy.paceOrder.length : rank, endMs: w.endMs });
  });
  // rotation: inside a group (same provider ⊕ model) the window to spend first takes the group's first slot
  const groups = new Map<string, Live[]>();
  for (const l of live) { const k = `${l.c.provider}\u0000${l.c.model}`; groups.set(k, [...(groups.get(k) ?? []), l]); }
  const slotted: Live[] = [...live];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const slots = members.map(m => slotted.indexOf(m)).sort((a, b) => a - b);
    const best = [...members].sort((a, b) => a.pace - b.pace || a.endMs - b.endMs || a.idx - b.idx);
    slots.forEach((s, i) => { slotted[s] = best[i]!; });
  }
  const billRank = (b: Billing) => { const i = policy.billingOrder.indexOf(b); return i < 0 ? policy.billingOrder.length : i; };
  const ordered = slotted.map((l, i) => ({ l, i })).sort((a, b) => billRank(a.l.c.billing) - billRank(b.l.c.billing) || a.i - b.i).map(x => x.l);
  const pick = ordered[0];
  if (!pick) {
    const supply = skipped.filter(s => s.why !== 'already tried in this run').length;
    return { ok: false, role, host, refused: `no brain can think on ${host} for ${role}: ${skipped.map(s => `${s.id} — ${s.why}`).join(' · ') || 'no candidates'}`, skipped, allOut: supply > 0 };
  }
  for (const l of ordered.slice(1)) skipped.push({ id: l.c.id, why: `ranked after ${pick.c.id}` });
  const rotated = pick.idx !== Math.min(...live.map(l => l.idx));
  const why = [
    `${pick.c.id} (${pick.c.provider}${pick.account ? `:${pick.account}` : ''} · ${pick.c.billing}) on ${host}`,
    rotated ? `rotation: ${policy.paceOrder[pick.pace] ?? 'unknown'} window${Number.isFinite(pick.endMs) ? ` (resets ${iso(pick.endMs)})` : ''} spent first` : null,
    skipped.filter(s => !s.why.startsWith('ranked after')).length ? `${skipped.filter(s => !s.why.startsWith('ranked after')).length} skipped` : null,
  ].filter(Boolean).join(' · ');
  return { ok: true, role, host, id: pick.c.id, provider: pick.c.provider, model: pick.c.model, billing: pick.c.billing, account: pick.account,
    why, skipped, failoverLeft: policy.failoverMaxPerRun - tried.length - 1 };
}
