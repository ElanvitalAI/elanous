// WEAVE-FREEZE-APPEND (door) — the one place the daemon (POST /v1/graphs/<id>/v2/freeze/<runId>) and the CLI
// (`eln graph freeze`) turn a finished run into the run-end strip and act on it: [이번만] · [버리기] · [굳히기] · [적용].
// The caller sends only (graphId, runId, choice): the door reads the run ledger itself (projectRunLedgerSteps →
// appendEventsFromRunSteps), the canon is the graph's ACTIVE stored version, and the proposal is folded here — nothing a
// caller computed locally is trusted. [적용] also requires the exact proposal text the person was shown (`confirm`) and
// is re-derived by applyFreeze; the callers' own gates (operator-only HTTP · a person at the terminal) make it a person's act.
import { createHash } from 'node:crypto';
import { loadRunLedger, type RunLedgerEntry } from '../../self-implement/run-ledger.js';
import { runLedgerDir } from '../../self-implement/run-ledger-paths.js';
import { projectRunLedgerSteps, type RunStep } from '../../self-implement/run-step-projection.js';
import { pinActiveGraph, type ApplyHistoryOptions } from './apply-history.js';
import {
  appendEventsFromRunSteps,
  applyFreeze,
  chooseDiscard,
  chooseFreeze,
  chooseOnce,
  freezeStrip,
  runLocalWeave,
  type FreezeProposal,
  type FreezeStrip,
  type RunLocalWeave,
} from './weave-freeze.js';

export type FreezeDoorChoice = 'strip' | 'once' | 'discard' | 'freeze' | 'apply';
export const FREEZE_DOOR_CHOICES: readonly FreezeDoorChoice[] = ['strip', 'once', 'discard', 'freeze', 'apply'];

export interface FreezeDoorOptions extends ApplyHistoryOptions {
  /** Run ledger directory (default: this state root's run-ledger). */
  readonly ledgerDir?: string;
}

export interface FreezeDoorRequest {
  readonly graphId: string;
  readonly runId: string;
  readonly choice: FreezeDoorChoice;
  /** Who acts (recorded in the tombstone / apply row). */
  readonly by: string;
  readonly why?: string;
  /** [적용] only: the proposal text the person confirmed (must equal the door's own fold). */
  readonly confirm?: string;
}

export type FreezeDoorError = 'run_not_found' | 'graph_not_stored' | 'run_of_other_graph' | 'run_graph_unknown' | 'run_in_progress' | 'confirm_required' | 'person_only' | 'not_applicable' | 'apply_failed';

export type FreezeDoorResult =
  | { readonly ok: true; readonly choice: 'strip'; readonly strip: FreezeStrip | null; readonly canonHash: string; readonly refused: RunLocalWeave['refused'] }
  | { readonly ok: true; readonly choice: 'once' }
  | { readonly ok: true; readonly choice: 'discard'; readonly tombstones: number }
  | { readonly ok: true; readonly choice: 'freeze'; readonly proposal: FreezeProposal; readonly digest: string }
  | { readonly ok: true; readonly choice: 'apply'; readonly hash: string; readonly seq: number; readonly why: string }
  | { readonly ok: false; readonly error: FreezeDoorError; readonly detail: string };

/** The run ledger spells a plain `to` edge as outcome `$default` and a brand-new edge as was `$absent` (ARG producers ·
 *  src/auto-research/research-turn.ts); the fold (weave-freeze.ts) spells both as ''. Translate at the door. */
export function ledgerStepsForFold(steps: readonly RunStep[]): RunStep[] {
  return steps.map((step) => step.type !== 'edge-rerouted' ? step : {
    ...step,
    outcome: step.outcome === '$default' ? '' : step.outcome,
    was: step.was === '$absent' ? '' : step.was,
  });
}

/** The short digest a person confirms (CLI) — of the exact proposal text the door folded. */
export function proposalDigest(nextYaml: string): string {
  return createHash('sha256').update(nextYaml).digest('hex').slice(0, 16);
}

/** The run-status values the ledger producers write for an ended run (running · parked · anything unknown = not ended). */
export const ENDED_RUN_STATUSES: ReadonlySet<string> = new Set(['completed', 'done', 'failed', 'cancelled']);

/** A run is over when its last lifecycle record says so: `terminal`, or a `run-status` naming an ended state. */
export function runFinished(entries: readonly RunLedgerEntry[]): boolean {
  const last = [...entries].reverse().find((entry) => entry.event === 'terminal' || (entry.event === 'run-status' && typeof entry.data.runStatus === 'string'));
  return last !== undefined && (last.event === 'terminal' || ENDED_RUN_STATUSES.has(String(last.data.runStatus)));
}

/** The run-local weave of a finished run, rebuilt from the durable run ledger against the graph's active version. */
export function loadRunLocalWeave(graphId: string, runId: string, opts: FreezeDoorOptions = {}):
  { readonly ok: true; readonly local: RunLocalWeave; readonly canonHash: string } | { readonly ok: false; readonly error: 'run_not_found' | 'graph_not_stored' | 'run_of_other_graph' | 'run_graph_unknown' | 'run_in_progress'; readonly detail: string } {
  const entries = loadRunLedger(runId, opts.ledgerDir ?? runLedgerDir());
  if (entries === null) return { ok: false, error: 'run_not_found', detail: `no run ledger for ${runId}` };
  const projection = projectRunLedgerSteps(runId, entries);
  // The ledger must say which weave ran: an unattributed ledger is never folded into a graph the caller names.
  if (projection.graph.graphId === null) return { ok: false, error: 'run_graph_unknown', detail: `run ${runId} does not record its graph` };
  if (projection.graph.graphId !== graphId) {
    return { ok: false, error: 'run_of_other_graph', detail: `run ${runId} ran ${projection.graph.graphId}, not ${graphId}` };
  }
  // The run-end strip is for a run that ended: a running run is still growing.
  if (!runFinished(entries)) return { ok: false, error: 'run_in_progress', detail: `run ${runId} has not ended — the strip opens when it does` };
  const canon = pinActiveGraph(graphId, opts);
  if (!canon) return { ok: false, error: 'graph_not_stored', detail: `${graphId} has no active v2 version to freeze into` };
  const local = runLocalWeave(canon.yaml, runId, appendEventsFromRunSteps(graphId, runId, ledgerStepsForFold(projection.steps)));
  return { ok: true, local, canonHash: canon.hash };
}

export function freezeDoor(request: FreezeDoorRequest, opts: FreezeDoorOptions = {}): FreezeDoorResult {
  const loaded = loadRunLocalWeave(request.graphId, request.runId, opts);
  if (!loaded.ok) return loaded;
  const { local } = loaded;
  switch (request.choice) {
    case 'strip':
      return { ok: true, choice: 'strip', strip: freezeStrip(local, opts), canonHash: loaded.canonHash, refused: local.refused };
    case 'once':
      chooseOnce(local);
      return { ok: true, choice: 'once' };
    case 'discard':
      return { ok: true, ...chooseDiscard(local, request.by, opts) };
    case 'freeze':
    {
      const proposal = chooseFreeze(local);
      return { ok: true, choice: 'freeze', proposal, digest: proposalDigest(proposal.nextYaml) };
    }
    case 'apply': {
      if (typeof request.confirm !== 'string' || !request.confirm) {
        return { ok: false, error: 'confirm_required', detail: '[적용] needs the proposal text the person confirmed — ask for [굳히기] first' };
      }
      const why = request.why?.trim() || `freeze run ${request.runId}`;
      const applied = applyFreeze(local, { nextYaml: request.confirm }, { kind: 'person', id: request.by }, why, opts);
      if (!applied.ok) return applied;
      return { ok: true, choice: 'apply', hash: applied.apply.hash, seq: applied.apply.row.seq, why: applied.apply.row.why };
    }
  }
}
