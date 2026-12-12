import type { WorkflowRunEvent } from '../../nexus/client';
import { calculateCostShares, type CostShareBreakdown, type CostShareEntry } from './cost-badges';

export type NodeCostShares = Omit<CostShareBreakdown, 'seconds' | 'tokens'>;
export type NodeUsageBadge = CostShareBreakdown;

export interface NodeRunResult {
  ok: boolean;
  error?: string;
  durationMs?: number;
  output?: unknown;
  pinned?: boolean;
  seconds?: number | null;
  tokens?: number | null;
  costShares?: NodeCostShares;
}

function asRecord(v: unknown): (CostShareEntry & { cost?: unknown; usage?: unknown }) | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  return v as CostShareEntry & { cost?: unknown; usage?: unknown };
}

const ENTRY_FIELDS = ['status', 'ok', 'tokens', 'inputTokens', 'outputTokens', 'usd', 'paidUsd', 'subscriptionUsd', 'apiUsd', 'grantUsd', 'billing', 'grantId'] as const;

/**
 * One node result → its usage badge, through the one cost-share calculation (cost-badges.ts · CANVAS-COST-BADGES-1).
 * A field is read from `cost`, then `usage`, then the result itself; duration from the result first. Null = «—».
 */
export function extractNodeUsageBadge(result: unknown): NodeUsageBadge | null {
  const raw = asRecord(result);
  if (!raw) return null;
  const sources = [asRecord(raw.cost), asRecord(raw.usage), raw];
  if (sources.some((src) => src?.ok === false)) return null;
  const entry: Record<string, unknown> = {};
  for (const field of ENTRY_FIELDS) {
    const from = sources.find((src) => src?.[field] !== undefined);
    if (from) entry[field] = from[field];
  }
  const durationMs = [raw, sources[1], sources[0]].find((src) => src?.durationMs !== undefined)?.durationMs;
  if (durationMs !== undefined) entry.durationMs = durationMs;
  return calculateCostShares([entry as CostShareEntry]);
}

export function latestNodeResult(
  events: ReadonlyArray<WorkflowRunEvent>,
  nodeId: string,
): NodeRunResult | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === 'node_done' && event.nodeId === nodeId && event.result) {
      const badge = extractNodeUsageBadge(event.result);
      if (!badge) return event.result;
      return {
        ...event.result,
        seconds: badge.seconds,
        tokens: badge.tokens,
        costShares: {
          subscriptionUsd: badge.subscriptionUsd,
          apiUsd: badge.apiUsd,
          grantUsd: badge.grantUsd,
          totalUsd: badge.totalUsd,
          subscriptionShare: badge.subscriptionShare,
          apiShare: badge.apiShare,
          grantShare: badge.grantShare,
        },
      };
    }
  }
  return null;
}

export function formatOutput(output: unknown): { text: string; isJson: boolean; truncated: boolean } {
  let text: string;
  let isJson = false;
  if (typeof output === 'string') {
    try {
      text = JSON.stringify(JSON.parse(output), null, 2);
      isJson = true;
    } catch {
      text = output;
    }
  } else {
    try {
      const json = JSON.stringify(output, null, 2);
      text = json ?? String(output);
      isJson = json !== undefined;
    } catch {
      text = String(output);
    }
  }
  return { text: text.slice(0, 4_000), isJson, truncated: text.length > 4_000 };
}
