import { createChatScreenEntry } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49244-4', title: 'A second screen request is busy while the first is being prepared',
  async run(ctx) {
    let release: ((reply: unknown) => void) | undefined;
    let calls = 0;
    const gate = createChatScreenEntry({
      acp: { send: async () => { calls++; if (calls > 1) return { ok: false }; return await new Promise(resolve => { release = resolve; }); } },
      sessionId: 'sim-session', isDesktop: true,
      consent: { granted: () => true, grant: () => {} },
      providers: { screen: 'configured provider', voice: 'configured provider' },
      askStart: async () => false, confirm: async () => false,
      onCard: () => {}, onMessage: () => {},
    });
    const first = gate.submit({ text: ':screen Notes: type "first"', via: 'text' });
    const second = await gate.submit({ text: ':screen Notes: type "second"', via: 'text' });
    release?.({ ok: false });
    await first;
    if (second.state !== 'busy' || calls !== 1) return simWorldFailure('second request must remain busy until preparation finishes', JSON.stringify({ second, calls }));
    ctx.recorder.event('corefix.screen.busy', { calls });
    return { ok: true };
  },
}];
