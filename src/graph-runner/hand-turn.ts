import type { InProcessHandler, InProcessHandlerContext } from './in-process-registry.js';

/** Provider-neutral hand boundary. Execution/instance selection is owned by the host. */
export interface HandTurnTerminal {
  status: 'completed' | 'interrupted' | 'cancelled' | 'failed';
  disposition: 'reusable' | 'broken';
  failure?: { class: 'gatekeeper' | 'usage_limit' | 'auth' | 'protocol' | 'crash' | 'timeout' | 'policy'; resetAt?: string };
}
export type HandTurnExecutor = (context: InProcessHandlerContext) => Promise<HandTurnTerminal>;

/** Adapter for a graph's handler: it never chooses a provider or retries a side effect. */
export function createHandTurnHandler(execute: HandTurnExecutor): InProcessHandler {
  return async context => {
    let terminal: HandTurnTerminal;
    try { terminal = await execute(context); }
    catch { return { ok: false, outcome: 'invalid', error: 'hand-turn-execution-unknown' }; }
    if (!terminal || !['completed', 'interrupted', 'cancelled', 'failed'].includes(terminal.status)
      || !['reusable', 'broken'].includes(terminal.disposition)
      || (terminal.status === 'failed' && (!terminal.failure || !['gatekeeper', 'usage_limit', 'auth', 'protocol', 'crash', 'timeout', 'policy'].includes(terminal.failure.class)))
      || (terminal.status !== 'failed' && terminal.failure)
      || (terminal.failure?.class === 'usage_limit' && (!terminal.failure.resetAt || !Number.isFinite(Date.parse(terminal.failure.resetAt))))) {
      return { ok: false, outcome: 'invalid', error: 'invalid-hand-terminal' };
    }
    // Usage limits take precedence over broken: reallocation must respect the reset window.
    const outcome = terminal.failure?.class === 'usage_limit' ? 'usage_limit'
      : terminal.disposition === 'broken' ? 'broken'
      : terminal.status === 'completed' ? 'completed' : 'failed';
    return { ok: true, outcome, result: terminal };
  };
}
