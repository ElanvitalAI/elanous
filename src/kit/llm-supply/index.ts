// LLM-SUPPLY-PACE (대표 12-17 03:1x «리뷰 공급자 문제는 단일 공통 로직을 쓰게» · 02:3x «구독 상황별로 적응형으로 비율도 배분» · 02:5x
// «멀티 계정은 codex·claude 둘 다 허용 · 그 안에서도 구독 남은 양별로»).
// S: each LLM use picked its provider and account by its own rule — a fixed review ratio, Claude reset-nearest, a codex 3-account
//    order — so a fresh window could sit unused while another use burned a nearly spent one.
// C: the facts were already shared (usage pace rows · Claude fuel samples); the RULE was not.
// Q: one pure rule that every use calls — provider share, then the account inside it — from «what is left, and when it resets»?
// A: two stages of the same quantity, pace = (stop line − used) ÷ hours to reset: ① `pickAccountByPace` (inside a provider: the highest
//    pace first · 0 when rejected · overage · held · never measured) ② `splitByPace` (members: base × Σ account paces, [floor, ceiling]).
//    A use differs only in its allowed set ⊕ base (its YAML row) and its own rules on top (review: independence · sticky).
//    First caller: the review split (kit/review-mix adaptiveReviewPolicy). Next (FU): hands · judge · author · loop voices · codex rotation.
// 세 얼굴: 관측 = PaceSplit.line ⊕ rows (the caller's ledger row) · 판단 근거 = the use's YAML (allowed ⊕ base ⊕ floor/ceiling ⊕
//          min_hours/unknown_reset_hours) ⊕ the facts it was given · 수복과 인계 = every member 0 → the caller waits (no silent pick).

/** One account of a member's subscription (a provider window), as the supply reader saw it. */
import { curveFactorFor } from '../resource-facts/llm-mix.js';
export interface SupplyAccount {
  /** The account alias (never an e-mail). */
  readonly account: string;
  /** Used share of the window, 0–1 · null = never measured (fail-closed: pace 0). */
  readonly used: number | null;
  /** The stop line of the window, 0–1 (accounts.yaml cap · hands.yaml fuel.stop_at · grok review cap). */
  readonly cap: number;
  /** When the window resets (ms) · null = unknown (adaptive.unknown_reset_hours). */
  readonly resetsAt: number | null;
  /** Why this account takes no review now (rejected · overage · five_hour hold · not logged in …) · null = usable. */
  readonly blocked: string | null;
}

export interface MemberSupply<K extends string = string> {
  readonly member: K;
  readonly accounts: readonly SupplyAccount[];
  /** The member as a whole is out (its own signal: codex level · failure streak · an agy block …) · null = not blocked. */
  readonly blocked: string | null;
}

export interface AdaptivePolicy {
  /** Lowest share (percent) of a member that has any pace (0 = none). */
  readonly floorPercent: number;
  /** Highest share (percent) of one member. */
  readonly ceilingPercent: number;
  /** A window resetting sooner than this counts this many hours (no division blow-up near the reset). */
  readonly minHours: number;
  /** A window with no reset fact counts this many hours. */
  readonly unknownResetHours: number;
  /** REVIEW-AMPLE-SUBSCRIPTION-FLOOR (12-18 지시 «구독은 안 쓰면 사라진다»): a member whose best live account still holds at least
   *  `minHeadroom` (cap − used, 0–1) keeps at least `floorPercent` of the split however far its reset is — %/h alone never starves an
   *  ample subscription. Absent = the plain floor only. */
  readonly ample?: { readonly minHeadroom: number; readonly floorPercent: number };
}

export interface AccountPaceRow {
  readonly account: string;
  readonly headroom: number;
  readonly hours: number | null;
  readonly pace: number;
  readonly why: string;
}

export interface MemberSupplyRow<K extends string = string> {
  readonly member: K;
  readonly base: number;
  readonly pace: number;
  readonly percent: number;
  /** The account the member runs on (highest pace) · null = none usable. */
  readonly account: string | null;
  readonly accounts: readonly AccountPaceRow[];
  readonly why: string;
}

export interface PaceSplit<K extends string = string> {
  /** Integer percents summing to 100 (all 0 = no member has room). */
  readonly shares: Readonly<Record<K, number>>;
  readonly rows: readonly MemberSupplyRow<K>[];
  /** One line: `terra 41 · claude-acp 33 · gemini-acp 18 · grok 8` (+ the zero reasons). */
  readonly line: string;
}

const HOUR = 3_600_000; // not-policy: ms per hour
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Pure ①: one account's pace = (cap − used) ÷ hours to reset · 0 when blocked or never measured. */
export function accountPace(a: SupplyAccount, now: number, p: Pick<AdaptivePolicy, 'minHours' | 'unknownResetHours'>): AccountPaceRow {
  if (a.blocked) return { account: a.account, headroom: 0, hours: null, pace: 0, why: a.blocked };
  if (a.used === null) return { account: a.account, headroom: 0, hours: null, pace: 0, why: 'no sample — fail-closed' };
  const headroom = Math.max(0, a.cap - a.used);
  if (headroom <= 0) return { account: a.account, headroom: 0, hours: null, pace: 0, why: `used ${Math.round(a.used * 100)}% ≥ cap ${Math.round(a.cap * 100)}%` };
  const hours = a.resetsAt !== null && a.resetsAt > now ? Math.max(p.minHours, (a.resetsAt - now) / HOUR) : p.unknownResetHours;
  return { account: a.account, headroom: r3(headroom), hours: Math.round(hours * 10) / 10, pace: headroom / hours,
    why: `${Math.round(headroom * 100)}% left ÷ ${Math.round(hours)}h${a.resetsAt === null ? ' (reset unknown)' : ''}` };
}

/** Pure ①': the account to run on — highest pace first (ties: sooner reset, then the given order) · null = none usable. */
export function pickAccountByPace(accounts: readonly SupplyAccount[], now: number, p: Pick<AdaptivePolicy, 'minHours' | 'unknownResetHours'>): { account: string | null; rows: AccountPaceRow[] } {
  const rows = accounts.map((a) => accountPace(a, now, p));
  const order = rows.map((r, i) => ({ r, i, reset: accounts[i]!.resetsAt ?? Infinity }))
    .filter((x) => x.r.pace > 0)
    .sort((x, y) => y.r.pace - x.r.pace || x.reset - y.reset || x.i - y.i);
  return { account: order[0]?.r.account ?? null, rows };
}

/** Exact bounded shares (water-filling): find t with Σ clamp(s_i·t, floor, ceil) = 1 by bisection — every live share ends in
 *  [floor, ceil] and they sum to 1. Zero shares stay zero. The bounds are widened when infeasible (floor × live > 1 · ceil × live < 1). */
function bounded(shares: readonly number[], p: Pick<AdaptivePolicy, 'floorPercent' | 'ceilingPercent'>, floors?: readonly number[]): { real: number[]; floorPct: number; ceilPct: number } {
  const live = shares.filter((x) => x > 0).length;
  if (live === 0) return { real: shares.map(() => 0), floorPct: 0, ceilPct: 100 }; // 출처: #47055 review.yaml adaptive / scene value
  const floorPct = Math.min(p.floorPercent, Math.floor(100 / live));
  const ceilPct = Math.max(p.ceilingPercent, Math.ceil(100 / live));
  // per-member floors (ample subscriptions) · infeasible (Σ > 100) → scaled down so they still fit · never above the ceiling
  const want = shares.map((x, i) => (x > 0 ? Math.min(ceilPct, Math.max(floorPct, floors?.[i] ?? floorPct)) : 0));
  const wantSum = want.reduce((a, b) => a + b, 0);
  const lows = want.map((f) => (wantSum > 100 ? (f * 100) / wantSum : f) / 100);
  const hi0 = ceilPct / 100;
  const at = (t: number) => shares.map((x, i) => (x > 0 ? Math.min(hi0, Math.max(lows[i]!, x * t)) : 0));
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  let lo = 0; let hi = 1;
  while (sum(at(hi)) < 1 && hi < 1e300) hi *= 2;
  for (let k = 0; k < 200; k++) { const mid = (lo + hi) / 2; if (sum(at(mid)) < 1) lo = mid; else hi = mid; } // not-policy: bisection steps (converges far below a 0.01 % share)
  const v = at(hi); const t = sum(v);
  return { real: v.map((x) => (x * 100) / t), floorPct, ceilPct };
}

/** Integer percents summing to 100 that stay inside [floorPct, ceilPct] (the bounds are integers): floor each real percent, then
 *  hand the remainder to the largest fractions (an entry with a fraction is below its real value ≤ ceil, so +1 never passes it). */
function toPercents(real: readonly number[], ceilPct: number): number[] {
  const out = real.map((v) => Math.floor(v + 1e-9));
  let left = 100 - out.reduce((a, b) => a + b, 0);
  if (real.every((v) => v <= 0)) return real.map(() => 0);
  const order = real.map((v, i) => ({ i, frac: v - Math.floor(v + 1e-9) })).filter((x) => real[x.i]! > 0).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; left > 0 && k < order.length * 2; k++) { const i = order[k % order.length]!.i; if (out[i]! < ceilPct) { out[i]! += 1; left--; } }
  return out;
}

/** Pure ② — THE supply split every LLM use calls (review now · hands · judge · author · voices to follow): member share = base ×
 *  Σ over its live accounts of (cap − used) ÷ hours to reset, clamped to [floor, ceiling], integer percent. `base` = the use's allowed
 *  set (weight 0 = not allowed) ⊕ multiplier. A blocked / unmeasured member = 0 and the rest absorb it. */
export function splitByPace<K extends string>(input: { base: Readonly<Record<K, number>>; supply: readonly MemberSupply<K>[]; policy: AdaptivePolicy; now: number }): PaceSplit<K> {
  const { base, policy, now } = input;
  const members = (Object.keys(base) as K[]).filter((m) => base[m] > 0);
  const rows0 = members.map((member) => {
    const s = input.supply.find((x) => x.member === member);
    const w = base[member];
    if (!s) return { member, base: w, pace: 0, account: null, accounts: [] as AccountPaceRow[], why: 'no supply fact — fail-closed' };
    if (s.blocked) return { member, base: w, pace: 0, account: null, accounts: [] as AccountPaceRow[], why: s.blocked };
    const pick = pickAccountByPace(s.accounts, now, policy);
    // LLM-CURVE-BYPASS-PATHS: the member's payer curve at its best window scales its pace (×0 = no share, not a floor share).
    const used = s.accounts.filter((a) => pick.rows.some((r) => r.account === a.account && r.pace > 0)).map((a) => a.used).filter((u): u is number => u !== null);
    const curve = curveFactorFor(member, used.length ? Math.min(...used) * 100 : null);
    const pace = pick.rows.reduce((a, r) => a + r.pace, 0) * curve;
    const why = curve <= 0 ? `usage curve ×0 (mix.yaml usage_curve)` : pace > 0 ? `pace ${r3(pace * 100)}%/h on ${pick.rows.filter((r) => r.pace > 0).length}/${pick.rows.length} accounts`
      : `no account with room (${pick.rows.map((r) => `${r.account}: ${r.why}`).join(' · ') || 'no account'})`;
    return { member, base: w, pace: pace * w, account: curve <= 0 ? null : pick.account, accounts: pick.rows, why };
  });
  const ampleFloors = rows0.map((r) => (policy.ample && r.pace > 0 && r.accounts.some((a) => a.pace > 0 && a.headroom >= policy.ample!.minHeadroom)
    ? policy.ample.floorPercent : policy.floorPercent));
  const b = bounded(rows0.map((r) => r.pace), policy, ampleFloors);
  const percents = toPercents(b.real, b.ceilPct);
  const rows: MemberSupplyRow<K>[] = rows0.map((r, i) => ({ ...r, pace: r3(r.pace * 100), percent: percents[i]! }));
  const shares = Object.fromEntries(rows.map((r) => [r.member, r.percent])) as Record<K, number>;
  const line = rows.map((r, i) => `${r.member} ${r.percent}${r.percent === 0 ? ` (${r.why})` : ampleFloors[i]! > policy.floorPercent && r.percent <= ampleFloors[i]! ? ' (ample floor)' : ''}`).join(' · ');
  return { shares, rows, line };
}
