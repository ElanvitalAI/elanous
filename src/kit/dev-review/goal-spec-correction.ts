// GOAL-SPEC-CORRECTION (JUDGE-LOAD-REDUCTION §2 · DEV-REVIEW-COMMON post-impl producer)
// Allows a hand/post-impl producer to propose a v1 -> v2 doneCriterion correction before the
// first judgment round with explicit diff, reason, and `path:line` evidence refs:
//   - Scope coordinator approval requires BOTH a server-bound `authenticatedSeat` AND an explicit
//     operational scope->coordinator mapping (OP msg:212046: bearer-only / self-asserted / role
//     strings forbidden; unregistered scopes never fall back to HQ).
//   - Protected must clauses (crown / data-loss / security / stop) cannot be weakened without valid
//     scope coordinator approval + reason.
//   - Edge -> FU moves are allowed freely when no protected must clause is weakened.
//   - At most 1 non-edge correction per judgment round (second correction in the same round refused).
//   - Append-only history preserves v1 -> v2 verbatim; judges read ONLY the latest approved criterion.
import { createHash } from 'node:crypto';

export type ProtectedMustCategory = 'crown' | 'data-loss' | 'security' | 'stop';

export interface ScopeCoordinatorPrincipal {
  /** Server-bound seat identity (e.g. from authenticated session boundary). Never self-asserted. */
  readonly authenticatedSeat?: string;
  /** True ONLY when the server boundary bound `authenticatedSeat` (not bearer-only or input args). */
  readonly serverBound: boolean;
}

/** Explicit operational mapping from registered scope ID to authorized coordinator seat IDs. */
export type ExplicitScopeCoordinators = Readonly<Record<string, readonly string[]>>;

export interface ScopeCoordinatorApproval {
  readonly principal: ScopeCoordinatorPrincipal;
  readonly reason: string;
  readonly approvedAt: string;
}

export interface GoalSpecCorrectionProposal {
  readonly cellId: string;
  readonly scope: string;
  readonly round: number;
  readonly v1Criterion: string;
  readonly v2Criterion: string;
  readonly reason: string;
  /** Code evidence references in `path:line` format. */
  readonly evidenceRefs: readonly string[];
  /** True when the proposed v2 relaxes or removes a protected must clause (crown/손실/보안/멈춤). */
  readonly weakensProtectedMust: boolean;
  readonly weakenedCategories?: readonly ProtectedMustCategory[];
  /** True when only moving edge clauses to FU (free pass unless a protected must is weakened). */
  readonly edgeToFuOnly?: boolean;
  readonly approval?: ScopeCoordinatorApproval;
}

export interface GoalSpecHistoryEntry {
  readonly version: number;
  readonly round: number;
  readonly cellId: string;
  readonly scope: string;
  readonly criterion: string;
  readonly previousHash: string | null;
  readonly hash: string;
  readonly reason: string;
  readonly evidenceRefs: readonly string[];
  readonly changeKind: 'initial' | 'spec-correction' | 'edge-to-fu';
  readonly approvedBy: string | null;
  readonly approvedReason: string | null;
  readonly at: string;
}

export type GoalSpecCorrectionRefusalCode =
  | 'invalid-proposal'
  | 'v1-mismatch'
  | 'round-limit-exceeded'
  | 'coordinator-approval-required'
  | 'unauthenticated-actor'
  | 'unregistered-scope'
  | 'unauthorized-coordinator';

export type GoalSpecCorrectionResult =
  | { readonly ok: true; readonly entry: GoalSpecHistoryEntry; readonly history: readonly GoalSpecHistoryEntry[] }
  | { readonly ok: false; readonly code: GoalSpecCorrectionRefusalCode; readonly reason: string };

const EVIDENCE_PATH_LINE = /^[A-Za-z0-9._/-]+:\d+$/;
const PROTECTED_MUST_MARKERS: readonly { readonly category: ProtectedMustCategory; readonly pattern: RegExp }[] = [
  { category: 'crown', pattern: /\u{1F451}|대표\s*요구|crown/iu },
  { category: 'data-loss', pattern: /데이터\s*손실|손실\s*방지|손실\s*0|data[- ]loss/iu },
  { category: 'security', pattern: /보안\s*4종|보안|security/iu },
  { category: 'stop', pattern: /멈춤|중단|stop/iu },
];

const hashText = (text: string): string => createHash('sha256').update(text.trim()).digest('hex').slice(0, 12);

/** Detect whether v2 drops any protected must marker category that was present in v1. */
export function detectWeakenedProtectedCategories(v1: string, v2: string): ProtectedMustCategory[] {
  const dropped: ProtectedMustCategory[] = [];
  for (const marker of PROTECTED_MUST_MARKERS) {
    if (marker.pattern.test(v1) && !marker.pattern.test(v2)) {
      dropped.push(marker.category);
    }
  }
  return dropped;
}

/**
 * OP msg:212046 fail-closed coordinator approval check:
 *   1. Actor must carry a server-bound `authenticatedSeat` (bearer-only / self-asserted refused).
 *   2. Scope must exist in the explicit operational scope->coordinator map (no HQ fallback).
 *   3. `authenticatedSeat` must be listed for that exact scope.
 *   4. Approval reason must be non-empty.
 */
export function authorizeScopeCoordinatorApproval(
  scope: string,
  approval: ScopeCoordinatorApproval | undefined,
  explicitCoordinators: ExplicitScopeCoordinators,
): { readonly ok: true; readonly seat: string; readonly reason: string } | { readonly ok: false; readonly code: GoalSpecCorrectionRefusalCode; readonly reason: string } {
  if (!approval) {
    return { ok: false, code: 'coordinator-approval-required', reason: 'scope coordinator approval is required' };
  }
  const seat = approval.principal.serverBound === true ? (approval.principal.authenticatedSeat?.trim() ?? '') : '';
  if (!seat) {
    return { ok: false, code: 'unauthenticated-actor', reason: 'server-bound authenticatedSeat is required (bearer-only or self-asserted actor refused)' };
  }
  const normalizedScope = scope.trim();
  if (!normalizedScope || !Object.hasOwn(explicitCoordinators, normalizedScope)) {
    return { ok: false, code: 'unregistered-scope', reason: `scope ${normalizedScope || '(empty)'} is not registered in explicit scope coordinators (no HQ fallback)` };
  }
  const allowed = explicitCoordinators[normalizedScope] ?? [];
  if (!allowed.includes(seat)) {
    return { ok: false, code: 'unauthorized-coordinator', reason: `seat ${seat} is not an authorized coordinator for scope ${normalizedScope}` };
  }
  const reason = approval.reason.trim();
  if (!reason) {
    return { ok: false, code: 'coordinator-approval-required', reason: 'scope coordinator approval requires an explicit reason' };
  }
  return { ok: true, seat, reason };
}

export interface GoalSpecLedger {
  seed(cellId: string, scope: string, v1Criterion: string, at?: string): GoalSpecHistoryEntry;
  history(cellId: string): readonly GoalSpecHistoryEntry[];
  latestApprovedEntry(cellId: string): GoalSpecHistoryEntry | undefined;
  /** The ONLY criterion string a judge may read: the latest approved (or initial v1) version. */
  latestApprovedCriterion(cellId: string): string | undefined;
  roundCorrectionCount(cellId: string, round: number): number;
  applyCorrection(
    proposal: GoalSpecCorrectionProposal,
    opts: { readonly explicitCoordinators: ExplicitScopeCoordinators; readonly now?: () => string },
  ): GoalSpecCorrectionResult;
}

/** In-memory append-only checklist criterion history ledger (v1 -> v2 ...). */
export function createGoalSpecLedger(): GoalSpecLedger {
  const byCell = new Map<string, GoalSpecHistoryEntry[]>();

  return {
    seed(cellId, scope, v1Criterion, at = '2026-12-01T00:00:00.000Z') {
      const existing = byCell.get(cellId);
      if (existing && existing.length > 0) return existing[0]!;
      const entry: GoalSpecHistoryEntry = {
        version: 1,
        round: 0,
        cellId,
        scope,
        criterion: v1Criterion.trim(),
        previousHash: null,
        hash: hashText(v1Criterion),
        reason: 'initial board doneCriterion',
        evidenceRefs: [],
        changeKind: 'initial',
        approvedBy: null,
        approvedReason: null,
        at,
      };
      byCell.set(cellId, [entry]);
      return entry;
    },

    history(cellId) {
      return [...(byCell.get(cellId) ?? [])];
    },

    latestApprovedEntry(cellId) {
      const rows = byCell.get(cellId);
      return rows && rows.length > 0 ? rows[rows.length - 1] : undefined;
    },

    latestApprovedCriterion(cellId) {
      const rows = byCell.get(cellId);
      return rows && rows.length > 0 ? rows[rows.length - 1]!.criterion : undefined;
    },

    roundCorrectionCount(cellId, round) {
      const rows = byCell.get(cellId) ?? [];
      return rows.filter((row) => row.changeKind === 'spec-correction' && row.round === round).length;
    },

    applyCorrection(proposal, opts) {
      const rows = byCell.get(proposal.cellId);
      if (!rows || rows.length === 0) {
        return { ok: false, code: 'v1-mismatch', reason: `cell ${proposal.cellId} has no initial v1 criterion in ledger` };
      }
      const current = rows[rows.length - 1]!;
      const v1 = proposal.v1Criterion.trim();
      const v2 = proposal.v2Criterion.trim();
      const reason = proposal.reason.trim();
      if (!v1 || !v2 || v1 === v2 || !reason) {
        return { ok: false, code: 'invalid-proposal', reason: 'correction requires non-empty distinct v1/v2 criteria and reason' };
      }
      if (!Number.isSafeInteger(proposal.round) || proposal.round < 1) {
        return { ok: false, code: 'invalid-proposal', reason: 'correction round must be a positive integer' };
      }
      if (
        proposal.evidenceRefs.length === 0 ||
        !proposal.evidenceRefs.every((ref) => EVIDENCE_PATH_LINE.test(ref))
      ) {
        return { ok: false, code: 'invalid-proposal', reason: 'correction requires at least one path:line evidence ref' };
      }
      if (v1 !== current.criterion) {
        return { ok: false, code: 'v1-mismatch', reason: 'proposal v1Criterion does not match latest approved criterion' };
      }

      const detectedWeakening = detectWeakenedProtectedCategories(v1, v2);
      const weakensProtected = proposal.weakensProtectedMust || detectedWeakening.length > 0;
      const isEdgeToFu = proposal.edgeToFuOnly === true && !weakensProtected;

      // Guard 1: At most 1 spec-correction per round (edge->FU moves stay free).
      if (!isEdgeToFu && this.roundCorrectionCount(proposal.cellId, proposal.round) >= 1) {
        return {
          ok: false,
          code: 'round-limit-exceeded',
          reason: `cell ${proposal.cellId} already applied 1 spec correction in round ${proposal.round}`,
        };
      }

      // Guard 2: Edge -> FU moves are allowed freely when no protected must is weakened.
      if (isEdgeToFu) {
        const entry: GoalSpecHistoryEntry = {
          version: current.version + 1,
          round: proposal.round,
          cellId: proposal.cellId,
          scope: proposal.scope,
          criterion: v2,
          previousHash: current.hash,
          hash: hashText(v2),
          reason,
          evidenceRefs: [...proposal.evidenceRefs],
          changeKind: 'edge-to-fu',
          approvedBy: null,
          approvedReason: null,
          at: opts.now ? opts.now() : '2026-12-01T00:00:00.000Z',
        };
        rows.push(entry);
        return { ok: true, entry, history: [...rows] };
      }

      // Guard 3: Protected must weakening & non-edge corrections require explicit server-bound scope coordinator approval.
      const auth = authorizeScopeCoordinatorApproval(proposal.scope, proposal.approval, opts.explicitCoordinators);
      if (!auth.ok) {
        return auth;
      }

      const entry: GoalSpecHistoryEntry = {
        version: current.version + 1,
        round: proposal.round,
        cellId: proposal.cellId,
        scope: proposal.scope,
        criterion: v2,
        previousHash: current.hash,
        hash: hashText(v2),
        reason,
        evidenceRefs: [...proposal.evidenceRefs],
        changeKind: 'spec-correction',
        approvedBy: auth.seat,
        approvedReason: auth.reason,
        at: proposal.approval?.approvedAt ?? (opts.now ? opts.now() : '2026-12-01T00:00:00.000Z'),
      };
      rows.push(entry);
      return { ok: true, entry, history: [...rows] };
    },
  };
}
