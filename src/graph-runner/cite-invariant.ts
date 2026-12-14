import type { InProcessHandlerResult } from './in-process-registry.js';

/** Reason recorded when a node declared `cite: true` finishes without any citation. */
export const CITE_INVARIANT_ERROR = 'post-invariant: cite requires non-empty result.citations';

/**
 * Node post invariant for `with: { cite: true }` (SEARCH-NODE-CITATIONS): a node that promises citations cannot
 * finish ok while `result.citations` is missing or empty. Other nodes and already-failed results pass through.
 */
export function enforceCiteInvariant<T extends InProcessHandlerResult>(nodeInput: unknown, result: T): T {
  if (!nodeInput || typeof nodeInput !== 'object' || Array.isArray(nodeInput)
    || (nodeInput as Record<string, unknown>).cite !== true) return result;
  if (!result || result.ok !== true) return result;
  const payload = result.result;
  const citations = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>).citations : undefined;
  if (Array.isArray(citations) && citations.length > 0) return result;
  return { ...result, ok: false, outcome: 'failed', error: CITE_INVARIANT_ERROR,
    evidence: { ...(result.evidence ?? {}), invariant: 'cite', citationCount: 0 } };
}
