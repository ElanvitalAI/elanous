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
  claimWake(input: { seat: string; by: string; nowMs: number; lastActivityMs?: number | null }): { ok: true } | { ok: false; line: string; by?: string };
  /** `eln work next` for `seat`: 0 = claimed `cell` · 3 = no ready cell · 4 = the hand already holds work (WIP 1 · own PR). */
  workNext(seat: string, nowMs: number): { code: 0; cell: string; line: string; lentTo?: string } | { code: 3 | 4; line: string };
}

/** Claim one cell FOR `seat` through the one door (wake ledger first, then `eln work next`). */
export function claimForHand(seatRaw: string, input: { by: string; nowMs: number; lastActivityMs?: number | null }, ports: ClaimForPorts): ClaimForResult {
  const seat = seatRaw.trim().toUpperCase();
  let wake: ReturnType<ClaimForPorts['claimWake']>;
  try { wake = ports.claimWake({ seat, by: input.by, nowMs: input.nowMs, ...(input.lastActivityMs !== undefined ? { lastActivityMs: input.lastActivityMs } : {}) }); }
  catch (error) { return { ok: false, reason: 'error', line: `wake ledger: ${String(error).slice(0, 120)}` }; }
  // ASSIGN-ACTIVE (대표 11-30 09:5x · live 00:02Z «대신 잡기 실패 — woken — already woken by HAND-STEWARD»): the window keeps two
  // supervisors off one hand — the caller's OWN earlier wake (its hint → its claim) is the same lineage, not a second pairer.
  if (!wake.ok && (wake.by ?? '').toUpperCase() !== input.by.trim().toUpperCase()) return { ok: false, reason: 'woken', line: wake.line.slice(0, 160) };
  try {
    const r = ports.workNext(seat, input.nowMs);
    if (r.code === 0) return { ok: true, cell: r.cell, line: r.line.slice(0, 200), ...(r.lentTo ? { lentTo: r.lentTo } : {}) };
    return { ok: false, reason: r.code === 4 ? 'wip' : 'empty', line: r.line.slice(0, 160) };
  } catch (error) { return { ok: false, reason: 'error', line: `work next: ${String(error).slice(0, 120)}` }; }
}

/** ASSIGN-ACTIVE ① (대표 11-30 09:5x «배정 뒤 10분 안 첫 턴 없으면 다음 손»): the claims a caller made (`claim-for:<cell>@<seat>`
 *  rows of its acted map) whose hand shows no turn `startMin` after the claim — the pane idle and idle since before the claim —
 *  still inside `holdMin` and not undone (`unclaim:<cell>@<seat>` at/after the claim). The caller unclaims them so the cell goes
 *  to the next hand. Pure · shared by every pairer that claims through this door. */
export function claimedWithoutTurn(acted: Readonly<Record<string, string>>, hands: readonly { readonly seat: string; readonly state: string; readonly since?: number }[], nowMs: number, startMin: number, holdMin: number): Array<{ cell: string; seat: string; ageMin: number }> {
  return Object.entries(acted).flatMap(([k, at]) => {
    if (!k.startsWith('claim-for:')) return [];
    const m = /^(.+)@([A-Za-z0-9._-]+)$/u.exec(k.slice('claim-for:'.length)); const atMs = Date.parse(at);
    if (!m || !Number.isFinite(atMs)) return [];
    const cell = m[1]!; const seat = m[2]!.toUpperCase();
    const ageMin = (nowMs - atMs) / 60_000;
    if (ageMin < startMin || ageMin >= holdMin) return [];
    const undone = acted[`unclaim:${cell}@${seat}`];
    if (undone && Date.parse(undone) >= atMs) return [];
    const hand = hands.find(h => h.seat.toUpperCase() === seat);
    return hand && hand.state === 'idle' && (hand.since === undefined || hand.since <= atMs) ? [{ cell, seat, ageMin }] : [];
  });
}
