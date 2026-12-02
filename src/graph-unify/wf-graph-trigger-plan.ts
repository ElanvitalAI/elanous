import { HOOK_IN_EVENT_TYPE } from '../graph-runner/graph-events.js';
import { isChatTriggerNode, isDiscordTriggerNode, isScheduleTriggerNode, isTelegramTriggerNode, isWebhookTriggerNode } from '../workflow-runtime/schema.js';
import type { WorkflowDefinition } from '../workflow-runtime/types.js';

// WF2G-EXECUTE slice 2 — the six trigger kinds of GRAPH-SCHEDULER §1-1, read off a workflow's trigger nodes.
// Pure: the plan says which graph trigger each workflow trigger node becomes; the native projection writes it
// into the graph's `loop.trigger` header and the firing adapter (wf-graph-triggers.ts) fires it through the one
// entrance `dispatchGraphTriggerRun`.

/** §1-1: ① time · ② event signal · ③ condition · ④ webhook · ⑤ MCP · ⑥ release-ready. */
export type WorkflowGraphTriggerKind = 'time' | 'event' | 'condition' | 'webhook' | 'mcp' | 'release';

/** §1-1 ⑤: the event type a graph declares in loop.trigger.events to receive MCP tool calls / notifications. */
export const MCP_IN_EVENT_TYPE = 'mcp.in';

/** §1-1 ②: the event type a workflow's discord / telegram / chat trigger node becomes. */
export function workflowSignalEventType(variant: 'discord' | 'telegram' | 'chat'): string {
  return `workflow.${variant}`;
}

export interface WorkflowGraphTriggerSource {
  readonly kind: WorkflowGraphTriggerKind;
  /** The workflow trigger node this graph trigger carries; absent for graph-side-only kinds (⑤ MCP). */
  readonly nodeId?: string;
  /** ②④⑤: the declared loop.trigger.events type. */
  readonly eventType?: string;
}

export interface WorkflowGraphTriggerPlan {
  /** ①: the graph's loop.trigger.cron (one wall clock per graph). */
  readonly cron?: string;
  readonly timeZone?: string;
  /** ②④⑤: loop.trigger.events, in declaration order. */
  readonly events: readonly string[];
  readonly sources: readonly WorkflowGraphTriggerSource[];
  /** Workflow trigger nodes that have no graph trigger form, with the reason (never silently dropped). */
  readonly unmapped: readonly { readonly nodeId: string; readonly reason: string }[];
}

/** Graph-side declarations a workflow cannot express today (no workflow MCP trigger node exists). */
export interface WorkflowGraphSideTriggers {
  /** ⑤: declare `mcp.in` so MCP tool calls / notifications can fire the projected workflow. */
  readonly mcp?: boolean;
}

/** Map each workflow trigger node to its graph trigger. ③ condition and ⑥ release-ready have no workflow node:
 *  they live in the trigger registry declaration / release countdown, not in loop.trigger. A manual trigger is a
 *  direct run, not a trigger kind. */
export function workflowGraphTriggerPlan(workflow: WorkflowDefinition, graphSide: WorkflowGraphSideTriggers = {}): WorkflowGraphTriggerPlan {
  let cron: string | undefined;
  let timeZone: string | undefined;
  const events: string[] = [];
  const sources: WorkflowGraphTriggerSource[] = [];
  const unmapped: { nodeId: string; reason: string }[] = [];
  const declare = (kind: WorkflowGraphTriggerKind, eventType: string, nodeId?: string): void => {
    if (events.includes(eventType)) {
      if (nodeId) unmapped.push({ nodeId, reason: `${eventType} is already carried by another trigger node (one per graph)` });
      return;
    }
    events.push(eventType);
    sources.push({ kind, eventType, ...(nodeId ? { nodeId } : {}) });
  };
  for (const node of workflow.nodes) {
    if (isScheduleTriggerNode(node)) {
      const schedule = node.scheduleTrigger;
      if (schedule.enabled === false) unmapped.push({ nodeId: node.id, reason: 'schedule trigger disabled' });
      else if (schedule.type !== 'cron' || !schedule.cron)
        unmapped.push({ nodeId: node.id, reason: 'interval schedule has no wall-clock form (CORE D21: move it to a ③ condition)' });
      else if (cron !== undefined) unmapped.push({ nodeId: node.id, reason: 'a graph carries one loop.trigger.cron' });
      else {
        cron = schedule.cron;
        timeZone = schedule.timezone;
        sources.push({ kind: 'time', nodeId: node.id });
      }
    } else if (isWebhookTriggerNode(node)) declare('webhook', HOOK_IN_EVENT_TYPE, node.id);
    else if (isDiscordTriggerNode(node)) declare('event', workflowSignalEventType('discord'), node.id);
    else if (isTelegramTriggerNode(node)) declare('event', workflowSignalEventType('telegram'), node.id);
    else if (isChatTriggerNode(node)) declare('event', workflowSignalEventType('chat'), node.id);
  }
  if (graphSide.mcp) declare('mcp', MCP_IN_EVENT_TYPE);
  return { ...(cron === undefined ? {} : { cron }), ...(timeZone === undefined ? {} : { timeZone }), events, sources, unmapped };
}
