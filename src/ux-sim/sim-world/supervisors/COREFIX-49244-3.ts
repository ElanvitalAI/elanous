import { createScreenChatGate, type ScreenChatEvent } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49244-3', title: 'Stopping a screen task prevents later execution and produces a stopped card',
  async run(ctx) {
    for (const stage of ['consent', 'confirm', 'run'] as const) {
      const events: ScreenChatEvent[] = [];
      let release: ((value: boolean) => void) | undefined;
      let started = 0;
      let enteredRun!: () => void;
      const runEntered = new Promise<void>(resolve => { enteredRun = resolve; });
      const gate = createScreenChatGate({
        consent: { granted: () => stage !== 'consent', grant: () => {} },
        providers: { screen: 'configured screen provider', voice: 'configured voice provider' },
        ask: () => new Promise(resolve => { release = resolve; }),
        confirm: () => stage === 'confirm' ? new Promise(resolve => { release = resolve; }) : Promise.resolve(true),
        emit: event => events.push(event),
        run: async (_instruction, { signal }) => {
          started++;
          enteredRun();
          if (signal.aborted) throw new Error('stopped');
          return await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
        },
      });
      const pending = gate.submit({ text: ':screen Notes: delete old note', via: 'text' });
      if (stage === 'run') await runEntered;
      gate.escape(); gate.escape();
      release?.(true);
      const result = await pending;
      const cards = events.filter(event => event.type === 'card');
      if (result.state !== 'stopped' || cards.length !== 1 || started !== (stage === 'run' ? 1 : 0)) {
        return simWorldFailure('stop must produce one stopped card and prevent a later run', JSON.stringify({ stage, result, started, cards }));
      }
    }
    ctx.recorder.event('corefix.screen.stop', { checked: true });
    return { ok: true };
  },
}];
