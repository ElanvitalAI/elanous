import { join } from 'node:path';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { registerSeatPaneAddress, wakeRecipient, type WakeDeps, type WakeOutcome } from '../../../loops/msg-wake.js';
import { nextFirstScreenLines } from '../../../tui/branches/first-screen.js';
import type { SimWorldScenario } from '../types.js';

const typingGuidance: SimWorldScenario = {
  id: 'MSG-WAKE-TRY-TYPING-FALSE-BLOCK',
  title: 'An empty first-screen prompt takes one verified mail wake',
  async run(ctx) {
    const guidance = nextFirstScreenLines({
      width: 80, availableRows: 10, hasMessages: false, hasActivity: false,
      hasNotices: false, hasDraft: false, busy: false,
    });
    const root = ctx.universeRoot;
    const cases = [
      { name: 'first-screen', rows: [...guidance, '❯ '], result: 'injected', writes: 1 },
      { name: 'agent-question', rows: ['Which option should I use?', '❯ '], result: 'busy', writes: 0 },
      { name: 'draft', rows: [...guidance, '❯ Try typing: what can you do?'], result: 'busy', writes: 0 },
      { name: 'approval', rows: [...guidance, '❯ ', 'Enter to confirm · Esc to cancel'], result: 'busy', writes: 0 },
    ] as const;
    if (!guidance.includes('Try typing: what can you do?')) {
      return { ok: false, reason: 'first-screen fixture did not render the typing guidance', diff: guidance.join('\n') };
    }

    const observed: Array<{ sample: string; result: WakeOutcome['result']; reason: WakeOutcome['reason']; writes: number }> = [];
    for (const [index, sample] of cases.entries()) {
      let screen = sample.rows.join('\n');
      const writes: string[] = [];
      let journal = emptyJournal();
      const core = createElsCore({
        load: () => journal,
        save: (next) => { journal = next; },
        mailBadges: () => new Map(),
        spawn: () => ({
          id: 'sim-pty', isAlive: () => true, renderScreen: async () => screen,
          write: () => { throw new Error('expected a verified write'); },
          writeAll: async (text) => { writes.push(text); screen = 'Turn running'; },
          bracketedPasteEnabled: () => true, onExit: () => {}, kill: () => {},
        }),
      });
      core.start();
      try {
        const created = core.newPane({ ws: 'sim', cwd: root, command: ['sim-agent'] });
        if (created.exitCode !== 0) throw new Error(created.message);
        const { address } = JSON.parse(created.message) as { address: string };
        const deps: WakeDeps = {
          stateRoot: join(root, sample.name), seatStateRoot: join(root, sample.name, 'seats'), live: true,
          elsRequest: async (request) => {
            switch (request.op) {
              case 'ls': return core.list();
              case 'status': return core.status(request.pane);
              case 'send-verified': return core.sendVerified(request.pane, request.text, request.requireEmpty);
              default: throw new Error(`unexpected ELS request: ${request.op}`);
            }
          },
        };
        registerSeatPaneAddress({ address: 'SIM-RECIPIENT', paneId: `els:${address}`, kind: 'els', host: 'local', enableWake: true }, deps);
        const outcome = await wakeRecipient('SIM-RECIPIENT', index + 1, { from: 'SIM-SENDER' }, deps);
        const event = { sample: sample.name, result: outcome.result, reason: outcome.reason, writes: writes.length };
        ctx.recorder.event('msg-wake-typing-guidance', event);
        observed.push(event);
      } finally {
        core.stopAll();
      }
    }
    return cases.every((sample, index) => observed[index]?.result === sample.result && observed[index]?.writes === sample.writes)
      ? { ok: true }
      : { ok: false, reason: 'first-screen wake contract failed', diff: JSON.stringify(observed) };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [typingGuidance];
