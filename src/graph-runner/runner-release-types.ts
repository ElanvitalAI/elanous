import type { ReleaseStageState } from '../release-loop/stage-mail.js';
import type { AcceptedRegression, GateExecutorOverride, GatePodPoolOverride, GateShardRerouteOverride } from '../../scripts/release-loop/resume-types.js';
import type { AdaptiveGateHealAppendNodeRequest, AdaptiveGateHealRerunGateRequest } from '../../scripts/release-loop/adaptive-gate-heal-adapter.js';
import type { ReleaseOpEvent } from '../release-loop/op-channel.js';
import type { MsgStore } from '../msg/msg-store.js';

/** Release-only contracts composed into the generic runner. */
export interface GraphRunReleaseState {
  /** Release ARG append receipts keyed by the originating bus event identity. */
  adaptiveGateNodeAppends?: Array<{ eventId: string; request: AdaptiveGateHealAppendNodeRequest; graphRevision: number }>;
  /** Same-run host-to-Pod reruns are idempotent per gate failure event. */
  adaptiveGateReruns?: Array<{ eventId: string; request: AdaptiveGateHealRerunGateRequest }>;
  /** GATE-HOST-EXECUTOR — every explicit input change a resume made (what was set and what it replaced), oldest first. */
  inputOverrides?: Array<GateExecutorOverride | GatePodPoolOverride | GateShardRerouteOverride>;
}

export interface GraphRunReleaseOptions {
  /** Release-only: accept the recorded failed node without executing it, and expose its regression to known-issues. */
  releaseWaiver?: { nodeId: string; reason: string; requestedRegressions: AcceptedRegression[]; acceptedRegressions: AcceptedRegression[]; approvedBy?: string; introducedIds?: string[]; ownerWaived?: boolean; unmeasured?: string; carriedSweep?: { runId: string; version: string; cut: string; tip: string; commits: string[]; priorWaiverReason: string; priorWaiverAt?: string; source: string } };
  releasePwaFanOutWaiver?: { reason: string };
  /** Release-only: durable authorization ledger from which a waived graph transition must be consumed. */
  waiverLedgerRoot?: string;
  /** Release-only: add accepted issues independently of a waiver at a restart boundary. */
  releaseAcceptedRegressions?: { requested: AcceptedRegression[]; acceptedRegressions: AcceptedRegression[] };
  /** Release-only (GATE-HOST-EXECUTOR): run the restarted gate on this executor — recorded in `inputOverrides`, never a waiver. */
  releaseGateExecutor?: { executor: string; host?: string };
  /** Release-only (RESUME-GATE-POOL-OVERRIDE): replace the saved gate pool for this resumed gate. */
  releaseGatePodPool?: string;
  /** Release-only: remeasure a shard after the same-commit resume preflight. */
  releaseGateShardReroute?: { shard: string; host?: string; os?: 'darwin' | 'linux' };
  /** Release-only: explicit, reasoned restart after the graph's execution budget stopped the run. */
  releaseBudgetExceededResume?: { reason: string };
  /**
   * Set by the release program only: the checkout it resumes from and the release commit it was started for. A graph file inside
   * graphs/ of that checkout whose text is what that commit holds may use our recipes like a shipped graph (releaseCheckoutFile).
   * It is not `madeByUs`: it says nothing for a text of a member, a customer, an owner or the wizard, and nothing for another folder.
   */
  releaseCheckout?: { root: string; commit: string };
  /** Release resume: command checkout and cut tip, checked before every Bash dispatch. */
  releaseCommandSource?: { root: string; cutTip: string; git?: (args: string[]) => string };
  /** Internal fan-out child: the parent release ledger's verified cut tip. */
  branchCutTip?: string;
  /** Internal fan-out child: the original release graph snapshot (its entry-only graph is synthetic). */
  branchGraphSnapshot?: { graphSha: string; recipesSha: string };
  /** Parent outputs visible to a fan-out child, before its branch-local outputs. */
  branchParentOutputs?: Readonly<Record<string, unknown>>;
  /** Internal fan-out proof: parent revalidated the signed T6 post-gate route. */
  branchWaiverParentRunId?: string;
}

export interface GraphRunReleaseDeps {
  releaseStageMail?: (input: { runId: string; nodeId: string; state: ReleaseStageState }) => unknown;
  releaseOpEventWriter?: (store: MsgStore, event: ReleaseOpEvent) => unknown;
  releaseOpChannel?: boolean;
  releaseOpMode?: 'shadow' | 'operational' | (() => 'shadow' | 'operational');
  releaseOpDecisionObserver?: (event: { nodeId: string; decision: 'go' | 'no-go'; mode: 'shadow' | 'operational' }) => void;
  releaseGraphEventAdapters?: boolean;
}
