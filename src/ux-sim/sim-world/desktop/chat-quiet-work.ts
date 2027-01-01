// CHAT-QUIET-WORK (CEO 12-28) — «do not show the internal work in the talk; it even covers the whole screen».
// Real: the store's rows through restorableChatMessages, the live frames through runAcpForeignTurnObserver, the page's own ChatHistory.
// Fake: the brain (it calls twenty tools). Red with the ChatHistory of before: twenty rows of «1 step» and a heading «🔧 Bash».
import { runAcpForeignTurnObserver } from '../../../../apps/pwa/src/lib/chat-runtime';
import type { ChatMessage } from '../../../../apps/pwa/src/lib/chat-message-types';
import type { AcpConnection, AcpFrameHandler } from '../../../../apps/pwa/src/lib/daemon-client';
import { restorableChatMessages } from '../../../../apps/pwa/src/lib/session-restore';
import { renderPwa } from './overview-render.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HISTORY = '../../../../apps/pwa/src/components/chat/ChatHistory.tsx';
const STEPS = 20;
const INTERNAL = /Bash|🔧|\bsteps?\b|Chat work|\/private/;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-QUIET-WORK',
  title: 'Twenty steps of work are one line while they run and one small «What was done» afterwards, in a live and in an old conversation',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, ok: boolean, seen?: unknown) => {
      ctx.recorder.event('desktop.check', { name, ok, ...(seen === undefined ? {} : { seen }) });
      if (!ok) failures.push(`${name}${seen === undefined ? '' : `: ${JSON.stringify(seen)}`}`);
    };
    const user: ChatMessage = { id: 'u', role: 'user', text: 'Look at the board', timestamp: Date.now() };
    let answer: ChatMessage = { id: 'a', role: 'assistant', text: '', streaming: true, timestamp: Date.now() };
    let onFrame: AcpFrameHandler | undefined;
    const acp = { on: (_kind: string, handler: AcpFrameHandler) => { onFrame = handler; return () => { onFrame = undefined; }; }, onState: () => () => {} };
    const dispose = runAcpForeignTurnObserver(acp as unknown as AcpConnection, 'chat', {
      onPlaceholder: () => 'a', onPartialBlocks: (_id, blocks) => { answer = { ...answer, blocks }; }, onFinalize: () => {},
    });
    const page = await renderPwa(HISTORY, 'ChatHistory', () => ({}), { messages: [user], pending: true });
    /** What a person reads: the page without what is folded. */
    const talk = () => {
      const body = page.doc.body.cloneNode(true) as HTMLElement;
      for (const fold of body.querySelectorAll('details:not([open])')) for (const child of [...fold.children]) if (child.tagName !== 'SUMMARY') child.remove();
      return (body.textContent ?? '').replace(/\s+/g, ' ').trim();
    };
    try {
      const said = new Set<string>();
      for (let i = 0; i < STEPS; i++) {
        const frame = (update: object) => onFrame?.({ kind: 'sessionUpdate', method: 'session/update', params: { sessionId: 'chat', update } } as never);
        frame({ sessionUpdate: 'tool_call', toolCallId: `t${i}`, title: i % 2 ? 'Read' : 'Bash', rawInput: { command: 'ls /private/tmp' } });
        await page.update!({ messages: [user, answer], pending: true });
        const lines = page.doc.querySelectorAll('[data-elanous-working]');
        if (lines.length !== 1 || page.doc.querySelector('details') || INTERNAL.test(talk())) { check(`step ${i + 1} is one line`, false, talk()); break; }
        said.add(lines[0]!.querySelector('[role="status"]')?.textContent ?? '');
        frame({ sessionUpdate: 'tool_call_update', toolCallId: `t${i}`, status: 'completed' });
      }
      check('one line, its words change with the kind of step', JSON.stringify([...said].sort()) === JSON.stringify(['Working · reading files', 'Working · running a command']), [...said]);
      answer = { ...answer, streaming: false, text: 'All is well.', finalTextStart: 0 };
      await page.update!({ messages: [user, answer], pending: false });
      const work = () => [...page.doc.querySelectorAll<HTMLDetailsElement>('[data-elanous-turn-work]')];
      check('finished: the answer and one closed line', /All is well\.What was done$/.test(talk()) && !INTERNAL.test(talk()) && work().length === 1 && !work()[0]!.open, talk());
      check('no working line is left', !page.doc.querySelector('[data-elanous-working]'));
      check('it holds every step', work()[0]?.querySelectorAll('[data-elanous-step]').length === STEPS);

      const rows = [{ role: 'user', content: 'Look at the board' },
        ...Array.from({ length: STEPS }, () => [{ role: 'tool', toolName: 'Bash', toolResult: '{}', content: '' }, { role: 'assistant', content: '🔧 Bash' }, { role: 'user', content: '[tool_result]' }]).flat(),
        { role: 'assistant', content: 'The board is green.' }];
      await page.update!({ messages: restorableChatMessages(rows as never, Date.now()), pending: false });
      check('an old conversation: the same', /The board is green\.What was done$/.test(talk()) && !INTERNAL.test(talk()) && work().length === 1 && work()[0]!.querySelectorAll('[data-elanous-step]').length === STEPS, talk());
    } finally { dispose(); await page.close(); }
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
