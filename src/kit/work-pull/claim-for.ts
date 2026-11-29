// kit/work-pull/claim-for — STEWARDS-LIVE (대표 11-29 21:0x «행정관 셋 빠르게 정착 · 쉐도우 없이 시뮬 월드 통과 뒤 바로 실전»).
//
// S: three pairers put idle hands on cells — hand-steward (hint → claim-for through `eln work next`), the space steward's
//    R1 (`eln seat assign`) and steward:hq (a shadow ledger that only wrote «would pair» rows, 11-29 agreement 29 %).
// C: steward:hq live must not be a fourth path that re-judges what the doors already judge (#40806 board walk · #40807–17
//    hand contract scope · #40858 block clock · #40874 own open PR = WIP · per-hand block cap), and two supervisors must
//    never pair the same hand at once (OP 11-29 21:2x «hand-steward 와 hq 가 같은 손 동시 배정 0»).
// A: ONE claim-for door both supervisors call:
//      1. the shared wake ledger claim (seat/wake-ledger · sqlite immediate transaction · 20-min window, any waker) — the
//         first supervisor to touch a hand owns it for the window; the second gets `refused: woken` and moves on
//      2. `eln work next` for the hand (steward/space/work-next workNext) — the door picks the cell, applies every door rule,
//         and swaps the owner / writer with compare-and-set (a cell is never two hands')
//    The caller sends its own mail and wake (wording is the caller's) — the wake must NOT claim the ledger again.
// 세 얼굴: 관측 = work-next.jsonl (the door's row: claimed · wip · wip-pr · empty) ⊕ the caller's row · 판단 근거 = the
//   wake ledger ⊕ the door (no rule here) · 수복과 인계 = a refusal is capacity (the caller's defer row); a throw is the
//   caller's exception row.

export type ClaimForResult =
  | { readonly ok: true; readonly cell: string; readonly line: string; readonly lentTo?: string }
  | { readonly ok: false; readonly reason: 'woken' | 'wip' | 'empty' | 'error'; readonly line: string };

export interface ClaimForPorts {
  /** The shared wake ledger claim for `seat` (any waker · its window). */
  claimWake(input: { seat: string; by: string; nowMs: number; lastActivityMs?: number | null }): { ok: true } | { ok: false; line: string };
  /** `eln work next` for `seat`: 0 = claimed `cell` · 3 = no ready cell · 4 = the hand already holds work (WIP 1 · own PR). */
  workNext(seat: string, nowMs: number): { code: 0; cell: string; line: string; lentTo?: string } | { code: 3 | 4; line: string };
}

/** Claim one cell FOR `seat` through the one door (wake ledger first, then `eln work next`). */
export function claimForHand(seatRaw: string, input: { by: string; nowMs: number; lastActivityMs?: number | null }, ports: ClaimForPorts): ClaimForResult {
  const seat = seatRaw.trim().toUpperCase();
  let wake: ReturnType<ClaimForPorts['claimWake']>;
  try { wake = ports.claimWake({ seat, by: input.by, nowMs: input.nowMs, ...(input.lastActivityMs !== undefined ? { lastActivityMs: input.lastActivityMs } : {}) }); }
  catch (error) { return { ok: false, reason: 'error', line: `wake ledger: ${String(error).slice(0, 120)}` }; }
  if (!wake.ok) return { ok: false, reason: 'woken', line: wake.line.slice(0, 160) };
  try {
    const r = ports.workNext(seat, input.nowMs);
    if (r.code === 0) return { ok: true, cell: r.cell, line: r.line.slice(0, 200), ...(r.lentTo ? { lentTo: r.lentTo } : {}) };
    return { ok: false, reason: r.code === 4 ? 'wip' : 'empty', line: r.line.slice(0, 160) };
  } catch (error) { return { ok: false, reason: 'error', line: `work next: ${String(error).slice(0, 120)}` }; }
}
