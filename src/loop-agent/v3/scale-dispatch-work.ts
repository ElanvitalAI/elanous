import type { ScaleSupplyLane, ScaleWorkItem, ScaleWorkKind } from '../../kit/loop-scale-out/index.js';
import { capsuleRepoContext } from './scale-dispatch-capsules.js';

const REASON_KIND: Readonly<Record<string, ScaleWorkKind>> = { sign: 'judge-candidate', signable: 'judge-candidate', missing: 'e4-run', hold: 'e4-run', security: 'security-review' };

/** judge-butler: the queue rows its last tick wrote (last-tick.json `queue` · a failed tick leaves the previous rows = still waiting). */
/** estMs = the work estimate when the body gives none: one lease_ttl_min (the unit a live capsule renews in · the executor learns real ÷ estimate). */
export function judgeQueueItems(lastTick: unknown, nowMs: number, estMs: number, evidenceHead?: string | null): ScaleWorkItem[] {
  type QueueSnapshotRow = { cell?: string; reason?: string; since?: string; pr?: number; head?: string; evidenceCommandPresent?: boolean; scenePath?: string };
  const tick = lastTick as { scaleQueue?: readonly QueueSnapshotRow[]; queue?: readonly QueueSnapshotRow[] } | null;
  const rows = tick?.scaleQueue ?? tick?.queue ?? [];
  const asked = new Set<string>();
  return rows.flatMap((r): ScaleWorkItem[] => {
    const kind = r.reason ? REASON_KIND[r.reason] : undefined;
    if (!r.cell || !kind) return [];
    // A pre-gate snapshot cannot authorize an evidence run, even if the preceding judge tick failed.
    if (kind === 'e4-run' && r.evidenceCommandPresent !== true) return [];
    const at = r.since ? Date.parse(r.since) : NaN;
    const enq = Number.isFinite(at) ? at : nowMs;
    // Legacy queue snapshots did not carry PR facts; retain their existing shard identity.
    const head = r.head || (!r.pr && r.evidenceCommandPresent && evidenceHead) || enq.toString(16).padStart(12, '0');
    // An evidence run belongs to the cell. Its pull request has landed, so the open-PR gate would drop a row that carries it; the landed
    // head still names the run, one per cell, and an answered head is not asked again.
    if (kind === 'e4-run') {
      if (asked.has(r.cell)) return [];
      asked.add(r.cell);
      return [{ id: `${r.cell}:${kind}`, kind, cell: r.cell, head, ...(r.scenePath ? { scenePath: r.scenePath } : {}), enqueuedAtMs: enq, estDurationMs: estMs, estCostUsd: 0 }];
    }
    return [{ id: r.pr ? `${r.cell}:${kind}:${r.pr}:${head}` : `${r.cell}:${kind}`, kind, cell: r.cell, head, ...(r.scenePath ? { scenePath: r.scenePath } : {}), ...(r.pr ? { pr: r.pr } : {}), enqueuedAtMs: enq, estDurationMs: estMs, estCostUsd: 0 }];
  });
}

/** review-loop: review-required PR@head waits (land graph ledger ⊕ the butler's security-only requests · kit/review-loop). */
export function reviewWaitItems(waits: ReadonlyArray<{ pr: number; head: string; since: string; cell?: string }>, nowMs: number, estMs: number): ScaleWorkItem[] {
  return waits.map((w) => {
    const at = Date.parse(w.since);
    return { id: `PR#${w.pr}@${w.head.slice(0, 12)}`, kind: 'security-review' as const, cell: w.cell ?? `PR-${w.pr}`, head: w.head, pr: w.pr,
      enqueuedAtMs: Number.isFinite(at) ? at : nowMs, estDurationMs: estMs, estCostUsd: 0 };
  });
}

/**
 * GUARDIAN-LLM-SUPPLY adapter (대표 12-01 17:4x «리뷰·구현 LLM 은 수호자가 일괄 공급»): the ONE place a dispatcher asks for its LLM
 * lanes. TODO(GUARDIAN-LLM-SUPPLY): the guardian has no supply function yet → null = no lane gating (the review loop's own
 * review-mix pick still runs inside the review). Never read review-mix.yaml here.
 */
export function guardianSupplyLanes(_agentId: string): readonly ScaleSupplyLane[] | null {
  return null;
}

/**
 * SCALE-HEAD-GATE: a PR work item runs only while its PR is open at the same head (the shared open-PR snapshot — 0 GitHub calls).
 * Closed / merged → dropped · head moved → dropped (the source's next row carries the new head) · no PR (cell-level row) or a PR
 * the snapshot skipped (head unknown) → kept. `heads` null (no fresh snapshot) → everything kept (fail-open: never judge blind).
 */
export function gateOpenPrHeads(items: readonly ScaleWorkItem[], heads: ReadonlyMap<number, string | null> | null): { kept: ScaleWorkItem[]; closed: number; staleHead: number } {
  if (!heads) return { kept: [...items], closed: 0, staleHead: 0 };
  let closed = 0; let staleHead = 0;
  const kept = items.filter((it) => {
    if (typeof it.pr !== 'number' || it.pr <= 0) return true;
    if (!heads.has(it.pr)) { closed += 1; return false; }
    const cur = heads.get(it.pr);
    if (cur && it.head && !cur.toLowerCase().startsWith(it.head.slice(0, 12).toLowerCase())) { staleHead += 1; return false; }
    return true;
  });
  return { kept, closed, staleHead };
}

/** The live open-PR heads for the land repo (snapshot file only · stale_max_sec from gh-governor.yaml) · null = unknown. */
export function liveOpenPrHeads(stateRoot: string, nowMs: number): Map<number, string | null> | null {
  try {
    const g = require('../../kit/gh-governor/index.js') as typeof import('../../kit/gh-governor/index.js');
    const snap = require('../../kit/gh-governor/open-pr-snapshot.js') as typeof import('../../kit/gh-governor/open-pr-snapshot.js');
    const pol = g.liveGhGovernorPolicy();
    if (!pol) return null;
    const slug = capsuleRepoContext().env?.GH_REPO ?? null;
    return snap.peekOpenPrHeads(stateRoot, { slug }, nowMs, pol.snapshot.staleMaxSec * 1000);
  } catch { return null; }
}
