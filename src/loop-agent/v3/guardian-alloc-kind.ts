// LOOP-AGENT v3 Guardian LLM allocation publisher (RES-LLM-ALLOC-UNDER-GUARDIAN).
// Runs inside Guardian's fuel/patrol loop so Guardian is the single writer of <stateRoot>/llm-allocation/snapshot.json.
import {
  computeLlmAllocation,
  readLlmAllocationLedger,
  writeLlmAllocationLedger,
  type ComputeLlmAllocationInput,
  type LlmAllocationSnapshot,
  type WriteLlmAllocationResult,
} from '../../kit/llm-allocation/index.js';

export type PublishGuardianLlmAllocationResult =
  | { readonly ok: true; readonly snapshot: LlmAllocationSnapshot; readonly write: Extract<WriteLlmAllocationResult, { ok: true }> }
  | { readonly ok: false; readonly error: string };

/** Compute and atomically persist the next Guardian-owned LLM allocation snapshot under `stateRoot`. */
export function publishGuardianLlmAllocation(
  stateRoot: string,
  input: Omit<ComputeLlmAllocationInput, 'prev'>,
): PublishGuardianLlmAllocationResult {
  const existing = readLlmAllocationLedger(stateRoot);
  const prev = existing.ok ? existing.snapshot : null;
  let snapshot: LlmAllocationSnapshot;
  try {
    snapshot = computeLlmAllocation({ ...input, prev });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const write = writeLlmAllocationLedger(stateRoot, snapshot, 'GUARDIAN');
  if (!write.ok) return { ok: false, error: write.error };
  return { ok: true, snapshot, write };
}
