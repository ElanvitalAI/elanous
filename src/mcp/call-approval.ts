import { AsyncLocalStorage } from 'node:async_hooks';
import { toWireToolName } from '../tool-runtime/mcp-wire-name.js';

// The capability lives only in the dispatcher's asynchronous call chain, never in tool arguments.
const approvals = new AsyncLocalStorage<{ name: string; callId: string; used: boolean }>();

const unattended = new AsyncLocalStorage<true>();

/** Scheduled work and graph runs: nobody could be asked, so the person's list alone decides, as before. */
export function withoutPerson<T>(run: () => T): T {
  return unattended.run(true, run);
}

export function runsWithoutPerson(): boolean {
  return unattended.getStore() === true;
}

export function withMcpCallApproval<T>(name: string, callId: string, run: () => T): T {
  return approvals.run({ name: toWireToolName(name), callId, used: false }, run);
}

export function consumeMcpCallApproval(name: string): boolean {
  const approval = approvals.getStore();
  if (!approval || !approval.callId || approval.used || approval.name !== toWireToolName(name)) return false;
  approval.used = true;
  return true;
}
