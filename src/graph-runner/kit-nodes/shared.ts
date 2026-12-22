/**
 * HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: shared contract for per-kit `kit:*` graph node handlers.
 * Each kit lives in its own module under `kit-nodes/` and is wired through `registry.ts`.
 */
import type { InProcessHandlerResult } from '../in-process-registry.js';

export interface ExecuteKitNodeInput {
  readonly perceptionIO?: import('../../kit/perceive-av/runtime.js').PerceptionIO;
  readonly kitName: string;
  readonly action?: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly root: string;
  readonly stateRoot?: string;
  readonly receiptRollupAfterArchive?: (day: string) => void;
  readonly artifactsDir: string;
}

/** Request plus the normalized (trimmed · lower-cased) action the dispatcher resolved. */
export interface KitNodeRequest extends ExecuteKitNodeInput {
  readonly normalizedAction: string;
}

export type KitNodeHandler = (req: KitNodeRequest) => Promise<InProcessHandlerResult> | InProcessHandlerResult;

export function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
