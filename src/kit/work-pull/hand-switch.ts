// kit/work-pull/hand-switch — «손 전환 지연» KPI (대표 12-01 06:1x «agy 손들이 놀고 있다 · 작업 완료 뒤 다음 배정이 빠르게 안
// 된다» · 배정 A = DSP). One episode = a hand hands its cell off — its PR's FIRST green PREGATE receipt (the PR ready, not a
// draft) or `eln work block` — until the SAME hand claims its next cell. p50 over the window's closed episodes (want ≤ 3 min);
// an episode still open past 10 min is a DSP incident with its reason read from the hand's own pull rows:
//   WIP 막힘 (work next answered wip / wip-conflict / pr-done) · 준비 칸 0 (work next answered empty) · ✋ (the hand's raised
//   hand is open) · 연료 (no pull at all since the hand-off — no turn / no fuel).
// Facts are local files only (receipts dir · the open-PR snapshot file · fed facts work events · cell-blocks · work-next rows).
// A receipt counts only when the hand's latest claim before it is the cell the PR names (a late receipt of a cell the hand
// already left behind is not a new hand-off).
// 세 얼굴: 관측 = situation.json handSwitch ⊕ the line «손 전환» · 판단 근거 = this module (pure) · 수복과 인계 = the incident
// `hand-switch-slow:<HAND>` (owner DSP · liaison-map) resolves when the hand claims.

export type HandoffWhy = 'ready' | 'block';
export interface Handoff { readonly seat: string; readonly atMs: number; readonly why: HandoffWhy; readonly ref: string; readonly cells?: readonly string[] }
export interface Claim { readonly seat: string; readonly atMs: number; readonly cell: string }
export interface PullRow { readonly seat: string; readonly atMs: number; readonly outcome: string; readonly why?: string }
export type SlowReason = 'WIP 막힘' | '준비 칸 0' | '✋' | '연료';
export interface SwitchEpisode {
  readonly seat: string; readonly fromMs: number; readonly toMs: number | null; readonly minutes: number;
  readonly why: HandoffWhy; readonly ref: string; readonly reason?: SlowReason;
}
export interface HandSwitchInput {
  readonly nowMs: number; readonly windowMs: number; readonly slowMin: number;
  readonly handoffs: readonly Handoff[]; readonly claims: readonly Claim[]; readonly pulls: readonly PullRow[];
  /** Seats with an open raised hand (✋). */
  readonly raised: ReadonlySet<string>;
}
export interface HandSwitch {
  readonly p50Min: number | null; readonly closed: number;
  /** Open episodes past `slowMin` (the DSP incidents) · oldest first. */
  readonly slow: readonly SwitchEpisode[];
  readonly episodes: readonly SwitchEpisode[];
}

const up = (s: string): string => s.trim().toUpperCase();
const MIN = 60_000;

/** The reason an open episode is slow: the hand's own pull rows since the hand-off (newest decides). */
export function slowReasonOf(seat: string, fromMs: number, pulls: readonly PullRow[], raised: ReadonlySet<string>): SlowReason {
  if (raised.has(seat)) return '✋';
  const mine = pulls.filter((p) => up(p.seat) === seat && p.atMs >= fromMs).sort((a, b) => b.atMs - a.atMs);
  for (const p of mine) {
    if (p.outcome === 'wip' || p.outcome === 'wip-pr' || p.outcome === 'pr-done' || p.why === 'wip-conflict') return 'WIP 막힘';
    if (p.outcome === 'empty') return '준비 칸 0';
  }
  return '연료';
}

export function handSwitch(input: HandSwitchInput): HandSwitch {
  const since = input.nowMs - input.windowMs;
  const seats = new Set(input.claims.map((c) => up(c.seat))); // pull hands only: a seat that claims by `work next`
  type Ev = { atMs: number; kind: 'claim'; cell: string } | { atMs: number; kind: 'handoff'; h: Handoff };
  const bySeat = new Map<string, Ev[]>();
  const push = (seat: string, e: Ev): void => { const k = up(seat); if (!seats.has(k)) return; (bySeat.get(k) ?? bySeat.set(k, []).get(k)!).push(e); };
  for (const c of input.claims) push(c.seat, { atMs: c.atMs, kind: 'claim', cell: c.cell });
  for (const h of input.handoffs) push(h.seat, { atMs: h.atMs, kind: 'handoff', h });
  const episodes: SwitchEpisode[] = [];
  for (const [seat, evs] of bySeat) {
    evs.sort((a, b) => a.atMs - b.atMs || (a.kind === 'claim' ? 1 : -1));
    let lastClaim: string | null = null;
    let open: Handoff | null = null;
    for (const e of evs) {
      if (e.kind === 'claim') {
        if (open && open.atMs >= since) episodes.push({ seat, fromMs: open.atMs, toMs: e.atMs, minutes: (e.atMs - open.atMs) / MIN, why: open.why, ref: open.ref });
        open = null; lastClaim = e.cell;
        continue;
      }
      // A ready receipt of a cell the hand already left (its latest claim is another cell) is not a hand-off.
      if (e.h.why === 'ready' && lastClaim !== null && e.h.cells && !e.h.cells.some((c) => up(c) === up(lastClaim!))) continue;
      if (!open) open = e.h;
    }
    if (open && open.atMs >= since) {
      const minutes = (input.nowMs - open.atMs) / MIN;
      episodes.push({ seat, fromMs: open.atMs, toMs: null, minutes, why: open.why, ref: open.ref,
        ...(minutes > input.slowMin ? { reason: slowReasonOf(seat, open.atMs, input.pulls, input.raised) } : {}) });
    }
  }
  const closed = episodes.filter((e) => e.toMs !== null).map((e) => e.minutes).sort((a, b) => a - b);
  const p50 = closed.length ? (closed.length % 2 ? closed[(closed.length - 1) / 2]! : (closed[closed.length / 2 - 1]! + closed[closed.length / 2]!) / 2) : null;
  const slow = episodes.filter((e) => e.toMs === null && e.minutes > input.slowMin).sort((a, b) => a.fromMs - b.fromMs);
  return { p50Min: p50 === null ? null : Math.round(p50 * 10) / 10, closed: closed.length, slow, episodes };
}
