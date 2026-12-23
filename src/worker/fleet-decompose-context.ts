import type { InProcessHandlerContext } from '../graph-runner/in-process-registry.js';
import type { DecomposeGoal, DecomposePlan, FleetDecomposePolicy, SizeVerdict, SubCell } from './fleet-decompose.js';
import type { CarriedCell } from '../kit/fleet-conductor/split-harvest.js';
import type { MapReducePolicy } from './map-reduce.js';
import type { SubagentScaleOutPolicy } from './subagent-scale-out.js';

export interface DecomposeCard {
  readonly parent: string;
  readonly title: string;
  readonly questions: readonly string[];
  readonly why: string;
}

export interface FleetDecomposePorts {
  readonly policy: FleetDecomposePolicy;
  /** Named path exists in the repo the goal runs on. */
  readonly fileExists: (path: string) => boolean;
  /** A repo path is a file, a directory, or missing. */
  readonly pathState: (path: string) => 'file' | 'dir' | 'missing';
  /** Tracked repo files under scout.roots (the scout node's menu). */
  readonly listFiles: () => readonly string[];
  /** Files within the policy radius of these files (importers within radius_depth · the files themselves excluded). */
  readonly radiusOf: (files: readonly string[]) => readonly string[];
  readonly pastFailures: (cellId: string) => number;
  /** The brain layer: one completion (system, user) → text. */
  readonly llm: (system: string, user: string) => Promise<string>;
  readonly register: (sub: SubCell, parent: DecomposeGoal, plan: DecomposePlan) => Promise<{ ok: boolean; detail: string; cell?: CarriedCell }>;
  readonly runSubCell: (sub: SubCell, attempt: number, parent: DecomposeGoal, plan: DecomposePlan) => Promise<{ ok: boolean; pr: number | null; summary: string }>;
  readonly onInfraRetry?: (sub: string, cause: string) => void;
  readonly verifyParent: (parent: DecomposeGoal, prs: Readonly<Record<string, number | null>>) => Promise<{ verdict: 'pass' | 'fail' | 'unverified'; detail: string }>;
  readonly raiseCard: (card: DecomposeCard) => Promise<{ ok: boolean; id: string | null; detail: string }>;
  readonly markBlocked: (parent: DecomposeGoal, autopsy: string) => Promise<{ ok: boolean; detail: string }>;
  /** map-reduce@1 policy overrides (the sim pins them) — default graphs/policies/map-reduce.yaml / subagent-scale-out.yaml. */
  readonly mapReducePolicy?: MapReducePolicy;
  readonly scalePolicy?: SubagentScaleOutPolicy;
}

/** The answer of `register` when HQ writes the pieces from the envelope. */
export const HQ_TAKES_SPLIT = 'HQ writes this piece from the envelope';

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** A node's stored output → its handler `result` (the runner may keep it as a JSON string). */
export function resultOf(output: unknown): Record<string, unknown> | null {
  const parsed = typeof output === 'string' ? (() => { try { return JSON.parse(output) as unknown; } catch { return null; } })() : output;
  if (!isObj(parsed)) return null;
  return isObj(parsed.result) ? parsed.result : parsed;
}

export function goalOf(ctx: InProcessHandlerContext): DecomposeGoal {
  const input = (ctx.graphInput ?? ctx.input) as Record<string, unknown> | null;
  const g = isObj(input) && isObj(input.goal) ? input.goal : null;
  if (!g || typeof g.goal !== 'string' || typeof g.id !== 'string') throw new Error('goal-decompose: input.goal {id, goal} is required');
  return {
    id: g.id, goal: g.goal, contract: g.contract,
    ...(typeof g.cellId === 'string' && g.cellId.trim() ? { cellId: g.cellId.trim() } : {}),
    ...(typeof g.parent === 'string' && g.parent.trim() ? { parent: g.parent.trim() } : {}),
    ...(Array.isArray(g.files) ? { files: g.files.filter((f): f is string => typeof f === 'string') } : {}),
  };
}

export const planOf = (ctx: InProcessHandlerContext): DecomposePlan | null => {
  const r = resultOf(ctx.outputs.decompose);
  return r && isObj(r.plan) && Array.isArray((r.plan as { subcells?: unknown }).subcells) ? r.plan as unknown as DecomposePlan : null;
};
export const sizeOf = (ctx: InProcessHandlerContext): SizeVerdict | null => resultOf(ctx.outputs.size) as SizeVerdict | null;
