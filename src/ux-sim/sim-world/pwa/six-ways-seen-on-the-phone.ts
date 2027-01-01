// The ACP event enters the shipped turn runtime. The store and member answers are scripted.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const names = ['아주길고긴한국어이름을가진첫번째참여자', '아주길고긴한국어이름을가진두번째참여자', '아주길고긴한국어이름을가진세번째참여자'];
const result = (status: string) => ({ together: { round: 2, answer: '작은 출시를 선택합니다', open: '출시 날짜는 아직 정하지 못했습니다', members: names.map(name => ({ name, role: '검토를담당하는구성원', words: '이것이 구성원의 의견입니다', status })) } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-SEEN-ON-THE-PHONE', title: 'A phone returns to a completed debate',
  async run(ctx) {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://pwa.test/chat', pretendToBeVisual: true });
    const originals = Object.getOwnPropertyDescriptors(globalThis);
    for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    let root: { render(node: unknown): void; unmount(): void } | undefined;
    try {
      const React = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { runChatTurnAcp } = await import('../../../../apps/pwa/src/lib/chat-runtime');
      const { TogetherCard } = await import('../../../../apps/pwa/src/components/chat/blocks/TogetherCard');
      const { PhoneLook } = await import('../../../../apps/pwa/src/lib/phone-look');
      const { useTogetherCatchUp } = await import('../../../../apps/pwa/src/lib/use-together-catch-up');
      const listeners = new Set<(frame: unknown) => void>();
      const sendFrame = (update: object) => listeners.forEach(fn => fn({ params: { sessionId: 'phone-run', update } }));
      const acp = { on: (_kind: string, fn: (frame: unknown) => void) => { listeners.add(fn); return () => listeners.delete(fn); }, send: async (method: string) => {
        if (method === 'session/prompt') {
          sendFrame({ sessionUpdate: 'tool_call', toolCallId: 'debate', title: 'work_together' });
          sendFrame({ sessionUpdate: 'tool_call_update', toolCallId: 'debate', status: 'in_progress', rawOutput: result('working') });
        }
        return { stopReason: 'end_turn' };
      } };
      let liveBlocks: any[] = [];
      const client = { fetchJson: async () => ({ messages: [ { role: 'user', content: '어느 출시가 좋을까요?' }, { role: 'tool', content: '', toolName: 'work_together', toolResult: JSON.stringify(result('done')) }, { role: 'assistant', content: '결론입니다' } ] }) };
      const config = { baseUrl: 'https://pwa.test' };
      await runChatTurnAcp(acp as never, '어느 출시가 좋을까요?', { client: client as never, sessionId: 'phone-run', provider: 'subscription', setSessionId() {} }, { onPartialBlocks: blocks => { liveBlocks = blocks; } });
      const running = liveBlocks.find(b => b.kind === 'together');
      if (!running) return simWorldFailure(`U1 expected an ACP work_together event to create a running card, observed ${JSON.stringify(liveBlocks)}`);
      function Page() {
        const [messages, setMessages] = React.useState([{ id: 'u', role: 'user', text: '어느 출시가 좋을까요?', timestamp: 1 }, { id: 'a', role: 'assistant', text: '', timestamp: 2, blocks: liveBlocks }]);
        const session = React.useRef('phone-run');
        useTogetherCatchUp('phone-run', 'phone-run', client as never, config, session, setMessages);
        const cards = messages.flatMap((message: any) => (message.blocks ?? []).filter((block: any) => block.kind === 'together'));
        return React.createElement(PhoneLook, { value: true }, cards.map((block: any, i: number) => React.createElement(TogetherCard, { key: i, card: block.card })));
      }
      root = createRoot(dom.window.document.getElementById('root')!);
      await React.act(async () => { root!.render(React.createElement(Page)); });
      const page = dom.window.document;
      const progress = page.querySelector('[data-together-progress]');
      if (!progress || !progress.textContent?.includes('2번째 차례') || page.querySelector('[data-together-answer]') || !progress.className.includes('truncate')) return simWorldFailure(`C1 expected one truncated running line without an answer, observed ${page.body.innerHTML}`);
      await React.act(async () => { (progress as HTMLButtonElement).click(); });
      const rows = [...page.querySelectorAll('[data-together-member]')];
      if (rows.length !== 3 || rows.some((row, i) => !row.textContent?.includes(names[i]!) || !row.className.includes('[overflow-wrap:anywhere]'))) return simWorldFailure(`E1 expected three complete wrapping Korean member rows, observed ${rows.map(row => row.outerHTML).join(' / ')}`);
      Object.defineProperty(page, 'visibilityState', { configurable: true, value: 'hidden' });
      await React.act(async () => { page.dispatchEvent(new dom.window.Event('visibilitychange')); });
      // The outside world advances ten minutes; the completed tool trace is now in the stored run.
      const realNow = Date.now;
      try {
        Date.now = () => realNow() + 600_000;
        Object.defineProperty(page, 'visibilityState', { configurable: true, value: 'visible' });
        await React.act(async () => { page.dispatchEvent(new dom.window.Event('visibilitychange')); await new Promise(resolve => setTimeout(resolve, 0)); });
        await React.act(async () => { page.dispatchEvent(new dom.window.Event('visibilitychange')); await new Promise(resolve => setTimeout(resolve, 0)); });
      } finally { Date.now = realNow; }
      const answer = page.querySelector('[data-together-answer]');
      const open = page.querySelector('[data-together-open]');
      const cards = page.querySelectorAll('[data-elanous-together-card]');
      if (cards.length !== 1 || !answer?.textContent?.includes('작은 출시') || !open?.textContent?.includes('출시 날짜')) return simWorldFailure(`C2 expected one finished stored card with answer and open point after return, observed ${cards.length} cards, answer=${answer?.textContent}, open=${open?.textContent}`);
      if (!answer.className.includes('min-w-0') && !answer.querySelector('[class*="overflow-wrap:anywhere"]')) return simWorldFailure(`C1 expected long answer to wrap rather than scroll sideways, observed ${answer.outerHTML}`);
      ctx.recorder.event('pwa.together.phone', { running: true, members: rows.length, finished: true, cards: cards.length, elapsedMs: 600000 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`U1 expected the phone debate and stored return to complete, observed ${error instanceof Error ? error.stack : String(error)}`);
    } finally {
      if (root) { const { act } = requirePwa('react'); act(() => root!.unmount()); }
      dom.window.close();
      for (const [name, descriptor] of Object.entries(originals)) Object.defineProperty(globalThis, name, descriptor);
      for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'IS_REACT_ACT_ENVIRONMENT']) if (!(name in originals)) delete (globalThis as any)[name];
    }
  },
}];
