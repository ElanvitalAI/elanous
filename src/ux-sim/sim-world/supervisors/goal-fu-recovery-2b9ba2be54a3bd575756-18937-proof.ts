import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-2B9BA2BE54A3BD575756-18937-PROOF',
  title: 'Stop reaches an active approved two-computer handoff',
  async run(ctx) {
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    let observed = false;
    const service = createScreenEntryService({
      stateRoot: () => ctx.universeRoot, platform: () => 'darwin', stopHand: () => {},
      twoComputerRun: async (_parts, _call, plan) => {
        started();
        const signal = (plan as typeof plan & { signal?: AbortSignal }).signal;
        if (signal) {
          if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
          observed = signal.aborted;
        }
        return { ok: false, reason: 'stopped' };
      },
    });
    const call = { sessionId: 'owner', isLocalDesktop: true, isOperator: true };
    const params = { app: 'Notes', say: 'Windows do work then Mac do work' };
    const card = await service.prepare(call, params);
    if (!card.ok) return simWorldFailure(JSON.stringify(card), 'Expected a two-computer approval');
    const running = service.run(call, { ...params, approvalId: card.approvalId, planHash: card.planHash });
    await ready;
    const stop = await service.stop(call);
    const result = await running;
    if (!observed || !stop.ok || result.ok || result.reason !== 'stopped') return simWorldFailure(JSON.stringify({ observed, stop, result }), 'Expected stop to reach the active handoff and wait for it');
    ctx.recorder.event('handoff.stop', { observed });
    return { ok: true };
  },
}];
