import { AsyncLocalStorage } from 'node:async_hooks';

export const ACTION_GRAPH = 'action-run';

interface FingerVisit { graph: string; run: string; node: string; input: string }
const authorization = new AsyncLocalStorage<FingerVisit>();

/** Scope a decision to the exact visit whose phone proof was just verified. */
export function withFingerAuthorization<T>(visit: FingerVisit, decide: () => T): T {
  return authorization.run(visit, decide);
}

export function isFingerAuthorized(graph: string, run: string, node: string, input: string): boolean {
  const visit = authorization.getStore();
  return !!visit && visit.graph === graph && visit.run === run && visit.node === node && visit.input === input;
}
