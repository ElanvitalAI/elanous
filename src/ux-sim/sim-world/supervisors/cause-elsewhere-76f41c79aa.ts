import { createChatScreenEntry } from '../../../../apps/pwa/src/lib/chat-screen-entry';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-76F41C79AA',
  title: 'Typed steering reaches the active screen run',
  async run(ctx) {
    let started!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const steps: string[] = [], messages: string[] = [];
    const service = createScreenEntryService({ stateRoot: () => ctx.universeRoot, platform: () => 'darwin',
      twoComputerRun: async (_parts, _context, plan) => {
        started(); await held;
        if (!plan.computerSignals.windows.aborted) steps.push('windows second');
        if (!plan.computerSignals.mac.aborted) steps.push('mac second');
        return { ok: true, windows: plan.computerSignals.windows.aborted ? 'stopped' : 'done', mac: plan.computerSignals.mac.aborted ? 'stopped' : 'done' };
      },
    });
    const owner = { sessionId: 'owner', isLocalDesktop: true, isOperator: true };
    const actions: string[] = [];
    const entry = createChatScreenEntry({ sessionId: 'owner', isDesktop: true,
      consent: { granted: () => true, grant: () => {} }, providers: { screen: 'test', voice: 'test' },
      askStart: async () => true, confirm: async () => true, onCard: () => {}, onMessage: text => messages.push(text),
      acp: { send: async (_method, params) => {
        actions.push(String(params.action));
        if (params.action === 'prepare') return service.prepare(owner, params as never);
        if (params.action === 'run') return service.run(owner, params as never);
        if (params.action === 'steer') return service.steer(owner, params as never);
        throw new Error('unexpected action');
      } },
    });
    const running = entry.submit({ text: ':screen Notes: Independently: Windows make a table; Mac write a note', via: 'text' });
    try {
      await ready;
      const unrelated = await entry.submit({ text: ':screen Notes: type hello', via: 'text' });
      const steer = await entry.submit({ text: 'stop windows', via: 'text' });
      const again = await entry.submit({ text: 'stop windows', via: 'text' });
      ctx.recorder.event('steering', { unrelated, steer, again, actions, messages });
      if (unrelated.state !== 'busy') return simWorldFailure('another screen request must remain busy');
      if (steer.state !== 'declined' || again.state !== 'declined' || JSON.stringify(actions) !== JSON.stringify(['prepare', 'run', 'steer', 'steer']) || JSON.stringify(messages) !== JSON.stringify(['Stop requested.', 'Stop requested.'])) return simWorldFailure('typed steering was not routed and acknowledged', JSON.stringify({ steer, again, actions, messages }));
    } finally { release(); await running; }
    if (JSON.stringify(steps) !== JSON.stringify(['mac second'])) return simWorldFailure('only the Windows hand must stop', JSON.stringify(steps));
    return { ok: true };
  },
}];
