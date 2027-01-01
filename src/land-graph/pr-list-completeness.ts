import type { PrInfo } from './land-graph.js';

const completeness = new WeakMap<readonly PrInfo[], boolean>();
export function markPrListComplete<T extends readonly PrInfo[]>(prs: T, complete: boolean): T {
  completeness.set(prs, complete);
  return prs;
}
export function isPrListComplete(prs: readonly PrInfo[]): boolean {
  return completeness.get(prs) ?? true;
}
