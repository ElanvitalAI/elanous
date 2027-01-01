// CHAT-BROWSER-STEPS-IN-ONE-CALL — the chat sends the browser steps it already knows in ONE tool call.
// `browser_act` is one action per call: open → wait → read costs three calls (three model turns); the chat KNOWS the
// steps when it writes the call, so the list runs in order on the ONE contract (same router, same sticky page, same
// friction ledger). A `wait` inside the list is the chat's own «let the page settle» — machine-side, no person in it,
// so it sits freely between steps. STOP-ASK-CONTINUE: a handoff/consent step never sits in a list — the person acts —
// and the chat re-sends the remaining steps in a NEW call. Faces: judge = stop at the first failure with the reason
// (C3); the answer echoes the refusal verbatim (C3); refusal/handoff end the call (C2·C3); observe = a debug line.
import { debug } from '../debug/log.js';
import type { ContractAction, BrowserContract, Out } from '../browser-contract/contract.js';

/** One step the chat already knows. */
export interface BrowserStep {
  action: ContractAction;
  url?: string;
  selector?: string;
  text?: string;
  submit?: boolean;
  clear?: boolean;
  tabId?: number;
  goal?: string;
}

/** Steps that may sit in a list (`wait` included — machine-side; handoff/takeover ask the person and never batch). */
const LIST_ACTIONS: readonly ContractAction[] = ['state', 'open', 'snapshot', 'screenshot', 'click', 'type', 'wait'];

/** Codes that end the call: each is the person or the page answering, not a body fault. */
const CALL_ENDING_CODES = ['refused', 'handed-off', 'consent-required', 'consent-denied', 'not-shared', 'isolation-conflict'];

function stepReq(step: BrowserStep): { action: ContractAction; args: Out } {
  const args: Out = {};
  for (const k of ['url', 'selector', 'text', 'submit', 'clear', 'tabId', 'goal'] as const) {
    if (step[k] !== undefined) args[k] = step[k];
  }
  return { action: step.action, args };
}

/** Run the chat's steps in order on the one contract; stop at the first failure and say where. */
export async function runBrowserSteps(
  c: Pick<BrowserContract, 'act' | 'policy'>,
  steps: BrowserStep[],
): Promise<Out> {
  if (!Array.isArray(steps) || steps.length === 0) {
    return { ok: false, code: 'bad-request', output: 'steps must be a non-empty list' };
  }
  if (steps.length > c.policy.stepsMax) {
    return { ok: false, code: 'bad-request', output: `steps is longer than ${c.policy.stepsMax} — send the rest in another call` };
  }
  for (const s of steps) {
    if (!LIST_ACTIONS.includes(s.action)) {
      return { ok: false, code: 'bad-request', output: `step action "${String(s.action)}" cannot sit in a list — use browser_act for ${String(s.action)}` };
    }
  }
  const results: Array<Out & { step: number; action: ContractAction }> = [];
  for (let i = 0; i < steps.length; i++) {
    const r = await c.act(stepReq(steps[i]!));
    const entry: Out & { step: number; action: ContractAction } = { step: i + 1, action: steps[i]!.action, ...r };
    results.push(entry);
    if (r.ok !== true) {
      const code = String(r.code ?? 'failed');
      const where = `step ${i + 1} (${steps[i]!.action}) failed: ${String(r.output ?? r.code ?? 'failed')}`;
      // Stop at the first failure either way — the list never walks past a dead browser; a refusal echoes verbatim.
      return { ok: false, code, where, step: i + 1, action: steps[i]!.action, results, output: where };
    }
  }
  debug.log('browser-contract', 'steps', { steps: steps.length });
  return { ok: true, ran: results.length, results, output: `${results.length}/${steps.length} steps ran` };
}
