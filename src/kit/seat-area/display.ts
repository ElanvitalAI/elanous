// REMOTE-HAND-HND-POOL ③ (대표 11-30 09:4x «원격 탭도 이모지 + 소속을 표현») — the operator-screen name of a seat, from ONE place
// (graphs/policies/seat-roles.yaml `display`). Display only: the seat id (HAND-21) stays the identity — mail address, ledger
// key, registry row, pane seat — and the stored tab label is not touched.
//   general hand here           → display.hand.local   «🖐️ HAND-07»
//   general hand on another host → display.hand.remote  «🛰️ HAND-21 · minim5»
//   any other seat on another host → display.seat.remote «TC-H-REMOTE-1 · msb1» (absent = unchanged)
//   any other seat here (OP · COS · BRD · loop tabs) → unchanged: their titles are already their names.
// 세 얼굴: 관측 = the els side list / `eln seat pool` names · 판단 근거 = naming rule (generalName) ⊕ the templates · 수복 = no policy,
//          no template or an unreadable file → undefined (the screen keeps the plain id).
import { generalName } from './contract.js';
import { seatRuleOf, type SeatRolesPolicy } from './index.js';

const fill = (t: string, seat: string, host: string): string => t.replaceAll('{seat}', seat).replaceAll('{host}', host);

/** The display name of `seat` (on `host`, or here when host is absent) · undefined = show the id as it is. */
export function seatDisplayName(seatRaw: string, host: string | undefined, policy: SeatRolesPolicy): string | undefined {
  const seat = seatRaw.trim().toUpperCase();
  const d = policy.display;
  if (!d || !seat) return undefined;
  const where = host?.trim().toLowerCase();
  const hand = generalName(seat, policy);
  if (hand.ok && hand.kind === 'hand') return where ? fill(d.hand.remote, seat, where) : fill(d.hand.local, seat, '');
  return where && d.remoteSeat ? fill(d.remoteSeat, seat, where) : undefined;
}

/** Is `seat` a general pool hand by name (HAND-<nn>)? — the remote row's home when its host names no space. */
export function isGeneralHand(seat: string, policy: SeatRolesPolicy): boolean {
  const g = generalName(seat, policy);
  return g.ok && g.kind === 'hand';
}

/** HND-ONE-SPACE (대표 12-02): is `seat` a hand of the shared pool — a declared `kind: hand · pool: true` row (HAND-* covers HAND-07,
 *  HAND-CC-1 and HAND-AGY-4 · TC-H-* · HAND-TUI-* · MVP-B)? Its space is hands.home_workspace (HND) on whichever host its pane runs.
 *  The policy default never makes a pool hand here (an undeclared seat keeps its own space). */
export function isPoolHand(seat: string, policy: SeatRolesPolicy): boolean {
  const { key, rule } = seatRuleOf(seat, policy);
  return key !== 'default' && rule.kind === 'hand' && rule.pool;
}
