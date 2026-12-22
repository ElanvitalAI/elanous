// Observe the real chat gate and supervisor ledger; judge one card and one actionable line.
// Recovery stays human-owned: rendering a handoff never approves or retries a stopped run.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd): n/a;
// this slice formats an existing stop and creates no processes.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createScreenChatGate, type ScreenChatEvent } from '../../../../apps/pwa/src/lib/chat-screen-gate.js';
import { runOutputFirstCard, renderOutputCard } from '../../../rtcu/output-first-card.js';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { loadSupervisorPolicy, readSupervisorLedger } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-NEEDS-HUMAN-ONE-THING-CARD-PROOF',
  title: 'A blocked screen task emits one card explaining the blockage and one human action',
  async run(ctx) {
    try {
      const { createElement } = requirePwa('react');
      const { renderToStaticMarkup } = requirePwa('react-dom/server');
      const component = '../../../../apps/pwa/src/components/chat/blocks/OutputCardView.tsx';
      const { OutputCardView } = await import(new URL(component, import.meta.url).href);
      const root = join(ctx.universeRoot, `one-thing-${ctx.seed}`);
      const brain = supervisedBrain(root, Array.from({ length: loadSupervisorPolicy().repeat_frame_max },
        () => cmd('click 12 34', 1)));
      const app = brain.session.targetApp;
      const provider = createComputerUseProvider(brain.host);
      // Repeat the same request: first the real supervisor stops it, then immune memory pre-blocks it.
      for (const [index, reason, what] of [
        [0, 'repeat-frame', 'The screen stopped changing while the same action repeated.'],
        [1, 'immune-preblock', 'This task previously stopped on the same app.'],
      ] as const) {
        const events: ScreenChatEvent[] = [];
        const gate = createScreenChatGate({
          consent: { granted: () => true, grant() {} },
          providers: { screen: 'synthetic screen service', voice: 'synthetic speech' },
          ask: async () => true, confirm: async () => true, emit: event => events.push(event),
          run: (instruction, control) => runOutputFirstCard(instruction,
            { graph: 'one-thing', run: `run-${ctx.seed}-${index}`, node: 'hand' },
            { provider, focus: { current: () => app }, ...control }),
        });
        const result = await gate.submit({ text: `:screen ${app}: make a note`, via: 'text' });
        assert.equal(result.state, 'card');
        if (result.state !== 'card') throw new Error('Missing card');
        const card = result.card;
        assert.equal(events.filter(event => event.type === 'card').length, 1);
        assert.equal(card.status, 'needs-human');
        assert.equal(card.evidence.stopReason, `supervisor: ${reason}`);
        assert.deepEqual(card.blocked, { what, humanAction: 'Choose a different approach for this task.' });
        assert.ok(card.buttons.every(button => button.disabled));
        const text = renderOutputCard(card);
        assert.equal(text.split('\n').filter(line => line.startsWith('Next step:')).length, 1);
        const html: string = renderToStaticMarkup(createElement(OutputCardView, { card }));
        assert.equal((html.match(/data-elanous-output-card=/g) ?? []).length, 1);
        assert.equal((html.match(/Choose a different approach for this task\./g) ?? []).length, 1);
        assert.ok(html.includes(what));
        ctx.recorder.event('rtcu.needs-human-one-thing', { reason, cards: 1, action: card.blocked!.humanAction });
      }
      assert.equal(readSupervisorLedger(root).filter(row => row.type === 'computer-use.stop').length, 2);
      return { ok: true };
    } catch (error) { return simWorldFailure('One-thing handoff contract failed', String(error)); }
  },
}];
