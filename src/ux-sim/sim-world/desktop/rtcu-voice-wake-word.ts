import { askAddressee, createVoiceTranscriptHandler } from '../../../voice/addressee.js';
import { runOutputFirstCard, renderOutputCard, THINKING_LINE } from '../../../rtcu/output-first-card.js';
import { fakeDesktop, providerFor, cardPromiseBroken } from './GOAL-RTCU-OUTPUT-FIRST-CARD-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-VOICE-WAKE-WORD',
  title: 'A local wake and an addressed instruction produce one result card',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    const states: string[] = [], commands: string[] = [], notices: string[] = [], context: string[] = [];
    const desktop = fakeDesktop();
    let wiring: 'ok' | 'offline' | 'no-key' = 'ok';
    const results: Array<Promise<{ card: Awaited<ReturnType<typeof runOutputFirstCard>>; progress: string[]; key: string }>> = [];
    const handler = createVoiceTranscriptHandler({
      onWakeState: state => states.push(state),
      submit: text => {
        commands.push(text);
        const { provider, key } = providerFor(wiring, 'Notes');
        const progress: string[] = [];
        const run = `voice-${ctx.seed}-${wiring}`;
        results.push(runOutputFirstCard({ say: text, app: 'Notes' }, { graph: 'voice-scene', run, node: 'hand' },
          { provider, focus: desktop.focus, onProgress: line => progress.push(line) }).then(card => ({ card, progress, key })));
      },
      notify: text => notices.push(text),
      context: text => context.push(text),
    });
    check('initial state', handler.state(), 'standby');
    handler({ kind: 'final', text: 'Hey Elanous' });
    check('one wake', [handler.state(), states, commands], ['listening', ['listening'], []]);
    check('bare wake asks once', notices, [askAddressee]);
    handler({ kind: 'final', text: 'open Notes' });
    handler({ kind: 'final', text: 'She said open Notes' });
    check('unaddressed speech does not execute', commands, []);
    check('unknown request gets a second question', notices, [askAddressee, askAddressee]);
    check('conversation is context', context, ['She said open Notes']);
    handler({ kind: 'final', text: 'Elanous, open Notes' });
    check('addressed instruction', commands, ['open Notes']);
    check('rearmed', handler.state(), 'standby');

    for (const [mode, expected] of [['ok', 'done'], ['offline', 'failed'], ['no-key', 'needs-human']] as const) {
      if (mode !== 'ok') {
        wiring = mode;
        handler({ kind: 'final', text: 'Elanous, open Notes' });
      }
      const pending = results.shift();
      if (!pending) { failures.push(`${mode}: no result card was submitted`); continue; }
      const { card, progress, key } = await pending;
      check(`${mode} card`, cardPromiseBroken(card, expected, progress, key), null);
      check(`${mode} progress`, progress.every(line => line === THINKING_LINE), true);
      check(`${mode} no tool call`, /click |computer\.commands|freefall_run_task/i.test(renderOutputCard(card)), false);
      if (expected !== 'done') check(`${mode} human action`, Boolean(card.blocked?.humanAction), true);
      ctx.recorder.event('voice.result', { status: card.status, cardCount: 1 });
    }
    check('no duplicate cards', results.length, 0);
    handler.close();
    return failures.length ? { ok: false, reason: 'Voice scene checks failed', diff: failures.join('\n') } : { ok: true };
  },
}];
