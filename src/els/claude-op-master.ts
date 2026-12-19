// ELS-CLAUDE-OP-MASTER (대표 12-01 13:0x «els 컨트롤에 둘 다 문제가 없어야 하고 · Claude OP 역시 OP 컨트롤에 제한이 없어야 합니다»).
//
// S: Claude OP (a Claude Code session in seats/OP, outside every els pane) could `els loop open` / `els tab move`, but
//    `els rename tab` («only OP or the workspace coordinator»), `els input` and `els send` («pane token could not be proven»)
//    were refused — #41265 kept the same-uid fallback away from raw typing on purpose.
// A: the verified Claude OP session (proxy-identity.ts claudeOpMasterPeer: a grant, or a `claude` ancestor of this user whose
//    cwd is the OP seat folder) is the OP seat on the els main socket — the same peer OP every door already knows (rename ·
//    move · input · send · do · close-tab · baton · seat). The one judgement here: a process under ANOTHER seat's pane is never
//    promoted (review MF1 #41260 · JUD #39096 ⓒ) — only a caller outside every pane or under an OP-seated pane.
// 세 얼굴: 관측 = <state>/proxy/audit.jsonl `els-master` row per verified process · 인지 = claudeOpMasterSeat (pure) ·
//          수복 = a refused caller keeps the existing doors and their recovery lines.

import type { AllowRule } from './control.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

export const CLAUDE_OP_MASTER_PANE_PREFIX = 'claude-op:';

export interface MasterPeerSeat { readonly seat: 'OP'; readonly pane: string; readonly runtimeLive: () => boolean }

/**
 * ELS-CLAUDE-OP-PANE-PROOF (0.4.3 P0 · TC):
 * When `control-allow.json` explicitly authorizes principal `CLAUDE-OP` (not a wildcard `*` rule, and with no matching
 * explicit `deny` rule) for destructive/control ops (`close`, `input`, or `do`), a same-uid caller outside any non-OP
 * pane may use that principal as pane-token proof for OP-equal els control.
 */
export function claudeOpControlAllowProof(rules: readonly AllowRule[]): { readonly grantId: string; readonly live: () => boolean } | undefined {
  const matching = rules.filter((r) => r.principal.toUpperCase() === 'CLAUDE-OP');
  if (matching.length === 0) return undefined;
  const hasExplicitDeny = matching.some((r) => r.effect === 'deny' && r.workspace === '*' && r.pane === '*');
  if (hasExplicitDeny) return undefined;
  const hasControlAllow = matching.some((r) =>
    r.effect !== 'deny'
    && r.workspace === '*'
    && r.pane === '*'
    && r.actions.some((a) => a === 'close' || a === 'input' || a === 'do'),
  );
  if (!hasControlAllow) return undefined;
  return { grantId: 'control-allow-claude-op', live: () => true };
}

/**
 * The OP seat for a verified Claude OP peer, or undefined. `ancestorPaneSeat`: undefined = the caller sits under no els pane ·
 * null = under a pane with no seat · a word = under that seat's pane. Only «no pane», «an OP pane», or «a CLAUDE-OP pane» is promoted.
 */
export function claudeOpMasterSeat(input: {
  readonly verified: { readonly grantId: string; readonly live: () => boolean } | undefined;
  readonly underPane: boolean;
  readonly ancestorPaneSeat?: string | null;
}): MasterPeerSeat | undefined {
  if (!input.verified) return undefined;
  const ancestor = (input.ancestorPaneSeat ?? '').toUpperCase();
  if (input.underPane && !isOpFaceSeat(ancestor) && ancestor !== 'CLAUDE-OP') return undefined;
  return { seat: 'OP', pane: `${CLAUDE_OP_MASTER_PANE_PREFIX}${input.verified.grantId.slice(0, 12)}`, runtimeLive: input.verified.live };
}
