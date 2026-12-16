// kit/work-pull asking seats — DSP-ANSWER-ASKING-HANDS (12-16 20:20 · bottleneck doctor «claim_requests_unanswered=7» ·
// ladder-exhausted · lands 6/h of 30). Seven hands pulled `eln work next` → empty every few minutes while 0.4.17 held 886
// coordinator-owned ready cells — a hand takes a coordinator cell only on a DSP hint (WORK-NEXT-HINTED-COORD-CELL-PULL). DSP read
// the same hands as «stopped (no-pane)» / «blocked Nm» from the pane census → idle 0 → recover-stopped-hand mail + failed wake
// 61×/h and no hint. The hand's own pull is the freshest proof of life.
//
// 세 얼굴: 관측 = fed-state facts.jsonl (type work · source work-next) · 판단 근거 = the seat's latest work fact is `empty` within
//          the window · 수복과 인계 = the pairing body hints the asking hand (pull door honours the hint) — pure, fail-open callers.

export interface AskingHand { readonly seat: string; readonly state: string; readonly judge?: boolean; readonly cell?: string; readonly unobserved?: boolean }

/** Seats whose latest work fact is a fresh `eln work next → empty` (≤ freshMin before nowMs). Pure. */
export function askingSeatsFromFacts(rows: readonly Record<string, unknown>[], nowMs: number, freshMin: number): Set<string> {
  const latest = new Map<string, { at: number; state: string }>();
  for (const r of rows) {
    if (r.type !== 'work' || typeof r.seat !== 'string' || typeof r.ts !== 'string' || typeof r.state !== 'string') continue;
    const seat = r.seat.trim().toUpperCase();
    const at = Date.parse(r.ts);
    if (!seat || !Number.isFinite(at)) continue;
    if (at >= (latest.get(seat)?.at ?? -Infinity)) latest.set(seat, { at, state: r.state });
  }
  const out = new Set<string>();
  for (const [seat, row] of latest) if (row.state === 'empty' && row.at <= nowMs && nowMs - row.at <= freshMin * 60_000) out.add(seat);
  return out;
}

/** An asking hand the pane census could not see (no-pane · unobserved) and that holds no cell is idle — never «stopped». */
export function answerAskingHands<H extends AskingHand>(hands: readonly H[] | null, asking: ReadonlySet<string>): readonly H[] | null {
  if (!hands || asking.size === 0) return hands;
  return hands.map(h => !h.judge && !h.cell && h.state === 'no-pane' && asking.has(h.seat.toUpperCase())
    ? { ...h, state: 'idle', unobserved: false } : h);
}
