import type { ArgNodeAdjustment } from './arg-node-adjustment.js';
import type { GraphSubgraphAppendProposal, GraphSubscriptionDispatch } from './graph-subscriptions.js';
import type { GraphEvent } from './graph-events.js';
import type { GraphGrowth, GrowthCommand } from './graph-grow.js';
import type { AppBuildArgAppendNodeRequest } from './app-build/arg-repair-adapter.js';

/** Durable subscriber actions, adaptive graph edits, and growth receipts. */
export interface GraphRunAdaptiveState {
  adaptiveNodeAdjustments?: ArgNodeAdjustment[];
  /** Auditable dispositions for event-driven scheduler actions. */
  subscriptionActions?: Array<{ eventId: string; subscriberId: string; nodeId: string;
    action: GraphSubscriptionDispatch['action']; outcome: 'queued' | 'handled' | 'rejected'; reason?: string; at: string }>;
  /** Durable undispatched actions and wake continuation, restored after interruption/resume. */
  pendingSubscriptionActions?: Array<{ subscriberId: string; nodeId: string; action: GraphSubscriptionDispatch['action']; event: GraphEvent;
    returnTo?: string; failureTo?: string; errorTo?: string; recoveryTo?: string; appendNodeIds?: string[] }>;
  wakeContinuation?: { nodeId: string; returnTo?: string; failureTo?: string; errorTo?: string; recoveryTo?: string; appendNodeIds?: string[] };
  /** Validated append-only subgraphs installed by a subscriber and restored on resume. */
  subscriptionGraphAppends?: Array<{ proposal: GraphSubgraphAppendProposal; eventId: string; subscriberId: string }>;
  /** Subscriber-proposed event vocabulary and direct edges, durable across run resume. */
  adaptiveGraphVocabulary?: string[];
  adaptiveGraphEdges?: Array<{ from: string; to: string; triggerEvent: string; rationale: string; eventId: string; subscriberId: string }>;
  /** ARG-EFFECT-SKIP-REWIRE (cap L2 · run-scoped): skipped nodes with rationale and impact scope. */
  adaptiveSkippedNodes?: Array<{ nodeId: string; bypassTo: string; rationale: string; impactScope: string[]; eventId: string; subscriberId: string }>;
  /** ARG-EFFECT-SKIP-REWIRE (cap L2 · run-scoped): rewired edge target replacements. */
  adaptiveRewiredEdges?: Array<{ from: string; on: string; previousTo: string; to: string; rationale: string; eventId: string; subscriberId: string }>;
  /** Durable MRTR handoff emitted by a high-risk ARG open proposal. */
  argInputRequests?: Array<{ eventId: string; resultType: 'input_required';
    requestState: Readonly<Record<string, string | number>>;
    inputRequests: readonly { readonly kind: 'approval'; readonly prompt: string }[] }>;
  /** App-build ARG append receipts keyed by the originating bus event identity. */
  adaptiveAppBuildNodeAppends?: Array<{ eventId: string; request: AppBuildArgAppendNodeRequest; graphRevision: number }>;
  /** Monotonic revision for run-local graph appends; starts at 1 for the loaded graph. */
  graphRevision?: number;
  /** Failed event envelopes remain byte-for-byte retryable so successful subscribers dedupe. */
  pendingGraphEvents?: GraphEvent[];
  growth?: GraphGrowth[];
  growthRejections?: Array<{ from: string; outcome: string; reason: string }>;
  growthAttempts?: number;
  /** `rejected` can represent a cap refusal before proposer invocation; `proposal` means the proposer was actually called.
   * Legacy parked states without this field resume append-only, so their first recorded event may be applied/rejected. */
  growthEvents?: Array<{ phase: 'proposal' | 'parked' | 'applied' | 'rejected' | 'undo-available'; from: string; outcome: string; at: string; nodeId?: string; kind?: string; reason?: string; undo?: GraphGrowth['undo'] }>;
  growthPark?: { from: string; outcome: string; reason: string; decisionId: string; decisionRef: string; growth: GraphGrowth; command?: GrowthCommand; approval?: string };
}
