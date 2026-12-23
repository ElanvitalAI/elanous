// REVIEW-SUPPLY-ADAPTIVE (대표 12-17 01:2x «리뷰 Claude ACP 직접 빠르게 복구» → 02:2x~02:5x «리뷰 배분은 YAML · codex·claude·agy·grok ·
// 구독 상황별로 적응형으로 비율도 배분 · 멀티 계정은 그 안에서도 구독 남은 양별로»).
// S: the review mix was a fixed ratio (roles.yaml review mix) — 12-16 claude-acp sat at weight 0 all day while a fresh Claude login
//    had 75 % of its week left, and terra · agy · grok split the rest by PR number whatever each window still held.
// C: the supply facts already exist (the usage pace rows of kit/resource-facts/llm-mix · the Claude fuel samples of review-mix), but
//    no reader turned them into the review split; the Claude account pick (reset-nearest) and the codex rotation each had their own rule.
// Q: one pure rule that turns «what each subscription still holds, and when it resets» into the review split and the account inside it?
// A: two stages, both «headroom ÷ hours to reset» (pace):
//    ① account pace = (stop line − used) ÷ hours to its reset — 0 when rejected · overage · five_hour ≥ hold · no sample (fail-closed);
//    ② reviewer share = the sum of its live accounts' paces × its base weight (roles.yaml review mix = the allowed set ⊕ base) ·
//       floor/ceiling (review.yaml adaptive) · integer percent (largest remainder). A blocked reviewer = 0 → the others absorb it.
//    Inside a reviewer the account with the highest pace goes first (a window resetting sooner with room left = higher pace).
//    A new login is one more account row on the next read — no list to edit.
// 세 얼굴: 관측 = the decision line's `supply` part ⊕ the allocation ledger row (`reviewRouting.supply`: per reviewer headroom · pace ·
//          share · account · why) · 판단 근거 = roles.yaml review mix (allowed ⊕ base) ⊕ review.yaml adaptive (floor · ceiling ·
//          min_hours · unknown_reset_hours) ⊕ the usage pace rows ⊕ the Claude fuel samples · 수복과 인계 = every reviewer at 0 → no
//          reviewer (the review waits — the judge rules decide · never GLM).
import type { MixReviewer, MixWeights } from './index.js';
import { splitByPace, type AdaptivePolicy, type MemberSupply, type MemberSupplyRow, type SupplyAccount } from '../llm-supply/index.js';

export { accountPace, pickAccountByPace, type AccountPaceRow, type AdaptivePolicy, type SupplyAccount } from '../llm-supply/index.js';
export type ReviewerSupply = MemberSupply<MixReviewer>;
export type ReviewerSupplyRow = MemberSupplyRow<MixReviewer>;
export interface AdaptiveMix { readonly mix: MixWeights; readonly rows: readonly ReviewerSupplyRow[]; readonly line: string }

/** The review split = the common supply split (kit/llm-supply splitByPace) over the review allowed set → MixWeights. */
export function adaptiveReviewMix(input: { base: MixWeights; supply: readonly ReviewerSupply[]; policy: AdaptivePolicy & Pick<AdaptiveConfig, 'equalPair'>; now: number;
  /** REVIEW-NO-HARDCODED-REVIEWERS B3a: the policy's reviewer order and its omit_at_zero rows (default = the shipped policy's) */
  order?: readonly MixReviewer[]; omitAtZero?: (r: MixReviewer) => boolean }): AdaptiveMix {
  const split = (policy: AdaptivePolicy) => splitByPace<MixReviewer>({ base: input.base as Readonly<Record<MixReviewer, number>>, supply: input.supply, policy, now: input.now });
  let s = split(input.policy);
  const pair = input.policy.equalPair;
  // Apply parity only after the quota and availability checks. Keep the account picks and ledger in sync with the split.
  if (pair && s.rows.filter(r => r.percent > 0).length === pair.length && pair.every(r => s.shares[r] > 0)) {
    const half = 100 / pair.length;
    s = split({ ...input.policy, floorPercent: half, ceilingPercent: half });
  }
  const pct = (r: MixReviewer) => s.shares[r] ?? 0;
  const shipped = (): { order: MixReviewer[]; omit: (r: MixReviewer) => boolean } => {
    try {
      const p = (require('./index.js') as typeof import('./index.js')).loadReviewMixPolicy();
      return { order: Object.keys(p.reviewers), omit: (r) => !!p.reviewers[r]?.omitAtZero };
    } catch { return { order: Object.keys(input.base), omit: () => false }; }
  };
  const fallback = input.order && input.omitAtZero ? null : shipped();
  const order = input.order ?? fallback!.order;
  const omit = input.omitAtZero ?? fallback!.omit;
  return { mix: Object.fromEntries(order.flatMap((r) => { const n = pct(r); return n > 0 || !omit(r) ? [[r, n]] : []; })), rows: s.rows, line: s.line };
}



// ── the supply reader (pure: facts in, ReviewerSupply out) ────────────────────────────────────────────────────────────

/** review.yaml `adaptive.supply.<reviewer>`: `pace` = a usage pace id (`provider:account`) or a provider (every `<provider>:*` row) ·
 *  `pool: claude` = the Claude review accounts (fuel samples) · `cap_percent` = a lower stop line for reviews (grok 70). */
export interface SupplySource { readonly pace?: string; readonly pool?: 'claude'; readonly capPercent?: number }
export interface AdaptiveConfig extends AdaptivePolicy { readonly supply: Readonly<Partial<Record<MixReviewer, SupplySource>>>;
  readonly equalPair?: readonly MixReviewer[];
  /** GUARDIAN-ALLOC-PUBLISH-LIVE: the Guardian snapshot is the split while younger than this (absent = always compute live). */
  readonly snapshotMaxAgeMin?: number }

/** The usage pace row shape read here (kit/resource-facts/llm-mix PaceRow). */
export interface PaceFact { readonly id: string; readonly usedPercent: number | null; readonly capPercent: number; readonly endMs: number | null }
/** One Claude review account as the pool saw it: its sample's seven_day window and the pool verdict (pickClaudeAccount `looked`). */
export interface ClaudePoolFact { readonly account: string; readonly verdict: string; readonly sevenDay: { readonly used: number; readonly resetsAt: number } | null }

export function reviewSupplyFrom(input: {
  readonly config: AdaptiveConfig; readonly reviewers: readonly MixReviewer[]; readonly paceRows: readonly PaceFact[] | null;
  readonly claude: { readonly pool: readonly ClaudePoolFact[]; readonly stopAt: number }; readonly blocked: Readonly<Partial<Record<MixReviewer, string>>>;
  readonly now: number;
}): ReviewerSupply[] {
  return input.reviewers.map((reviewer) => {
    const blocked = input.blocked[reviewer] ?? null;
    const src = input.config.supply[reviewer];
    if (!src) return { member: reviewer, accounts: [], blocked: blocked ?? 'no supply source in review.yaml adaptive.supply' };
    if (src.pool === 'claude') {
      const accounts = input.claude.pool.map((a): SupplyAccount => {
        const ok = a.verdict.startsWith('ok');
        const live = a.sevenDay && a.sevenDay.resetsAt > input.now ? a.sevenDay : null;
        return { account: a.account, used: ok ? (live ? live.used : null) : null, cap: input.claude.stopAt, resetsAt: live?.resetsAt ?? null, blocked: ok ? (live ? null : 'no live seven_day sample — fail-closed') : a.verdict };
      });
      return { member: reviewer, accounts, blocked };
    }
    if (!input.paceRows) return { member: reviewer, accounts: [], blocked: blocked ?? 'no usage snapshot — fail-closed' };
    const id = src.pace ?? '';
    const rows = input.paceRows.filter((r) => r.id === id || r.id.startsWith(`${id}:`));
    const accounts = rows.map((r): SupplyAccount => {
      const capPct = Math.min(r.capPercent, src.capPercent ?? Infinity);
      // a window whose end has passed has reset — its used share is stale (fail-closed until the next usage reading)
      const ended = r.endMs !== null && r.endMs <= input.now;
      return { account: r.id.slice(r.id.indexOf(':') + 1), used: r.usedPercent === null || ended ? null : r.usedPercent / 100, cap: capPct / 100, resetsAt: r.endMs,
        blocked: ended ? 'window ended — stale usage (fail-closed)' : null };
    });
    return { member: reviewer, accounts, blocked: blocked ?? (accounts.length ? null : `no usage row for ${id} — fail-closed`) };
  });
}

/** Parse review.yaml `adaptive` (absent = the fixed mix as before). */
export function parseAdaptive(raw: unknown, reviewers: readonly MixReviewer[], bad: (path: string) => never): AdaptiveConfig | undefined {
  if (raw === undefined) return undefined;
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : bad('adaptive');
  const pct = (k: string, lo: number, hi: number): number => { const n = v[k]; return typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi ? n : bad(`adaptive.${k}`); };
  const floorPercent = pct('floor_percent', 0, 100); const ceilingPercent = pct('ceiling_percent', 1, 100);
  if (floorPercent > ceilingPercent) bad('adaptive.floor_percent (above ceiling_percent)');
  const minHours = pct('min_hours', 0.01, 1e6); const unknownResetHours = pct('unknown_reset_hours', 1, 1e6);
  const sup = v.supply && typeof v.supply === 'object' && !Array.isArray(v.supply) ? v.supply as Record<string, unknown> : bad('adaptive.supply');
  const supply: Partial<Record<MixReviewer, SupplySource>> = {};
  for (const [k, row] of Object.entries(sup)) {
    if (!(reviewers as readonly string[]).includes(k)) bad(`adaptive.supply.${k} (unknown reviewer)`);
    const s = row && typeof row === 'object' && !Array.isArray(row) ? row as Record<string, unknown> : bad(`adaptive.supply.${k}`);
    const pace = s.pace === undefined ? undefined : typeof s.pace === 'string' && s.pace.trim() ? s.pace.trim() : bad(`adaptive.supply.${k}.pace`);
    const pool = s.pool === undefined ? undefined : s.pool === 'claude' ? 'claude' as const : bad(`adaptive.supply.${k}.pool (claude)`);
    if (!!pace === !!pool) bad(`adaptive.supply.${k} (exactly one of pace | pool)`);
    const capPercent = s.cap_percent === undefined ? undefined : typeof s.cap_percent === 'number' && s.cap_percent > 0 && s.cap_percent <= 100 ? s.cap_percent : bad(`adaptive.supply.${k}.cap_percent`); // 출처: #47055 review.yaml adaptive / scene value
    supply[k as MixReviewer] = { ...(pace ? { pace } : {}), ...(pool ? { pool } : {}), ...(capPercent !== undefined ? { capPercent } : {}) };
  }
  const pair = v.equal_pair;
  if (pair !== undefined && (!Array.isArray(pair) || pair.length !== 2 || pair[0] === pair[1] || !pair.every(r => reviewers.includes(r)))) {
    bad('adaptive.equal_pair (two distinct reviewers)');
  }
  const snapshotMaxAgeMin = v.snapshot_max_age_min === undefined ? undefined : pct('snapshot_max_age_min', 1, 1440);
  // REVIEW-AMPLE-SUBSCRIPTION-FLOOR (12-18 지시): ample_floor { min_headroom_percent · floor_percent } — both in [0, 100] · floor ≤ ceiling
  let ample: AdaptivePolicy['ample'];
  if (v.ample_floor !== undefined) {
    const a = v.ample_floor && typeof v.ample_floor === 'object' && !Array.isArray(v.ample_floor) ? v.ample_floor as Record<string, unknown> : bad('adaptive.ample_floor');
    const n = (k: string): number => { const x = a[k]; return typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100 ? x : bad(`adaptive.ample_floor.${k}`); };
    const minHeadroomPct = n('min_headroom_percent'); const ampleFloor = n('floor_percent');
    if (ampleFloor > ceilingPercent) bad('adaptive.ample_floor.floor_percent (above ceiling_percent)');
    ample = { minHeadroom: minHeadroomPct / 100, floorPercent: ampleFloor };
  }
  return { floorPercent, ceilingPercent, minHours, unknownResetHours, supply, ...(ample ? { ample } : {}), ...(pair ? { equalPair: pair as MixReviewer[] } : {}), ...(snapshotMaxAgeMin !== undefined ? { snapshotMaxAgeMin } : {}) };
}
