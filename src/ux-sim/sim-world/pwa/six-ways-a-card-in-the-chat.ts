// SIX-WAYS-A-CARD-IN-THE-CHAT — shipped PWA card, exercised with a fake tool result and DOM.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const result = {
  together: {
    answer: 'Choose the smaller launch.',
    open: 'The final date still needs confirmation.',
    members: [
      { name: 'Mina', role: 'researcher', words: 'The data favors a smaller launch.', status: 'working' },
      { name: 'Joon', role: 'reviewer', words: 'I am checking one more customer interview.', status: 'waiting' },
      { name: 'Sora', role: 'planner', words: '', status: 'missing' },
    ],
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-CARD-IN-THE-CHAT',
  title: 'One card in chat shows the answer, open questions, and members',
  async run(ctx) {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://pwa.test/chat', pretendToBeVisual: true });
    const originals = Object.getOwnPropertyDescriptors(globalThis);
    for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
    try {
      const { createElement, act } = requirePwa('react') as { createElement: (...args: unknown[]) => unknown; act: (fn: () => void) => void };
      const { createRoot } = requirePwa('react-dom/client') as { createRoot: (node: Element) => { render: (node: unknown) => void; unmount: () => void } };
      const { pushToolCards } = await import('../../../../apps/pwa/src/lib/chat-runtime');
      const { restorableChatMessages } = await import('../../../../apps/pwa/src/lib/session-restore');
      const { TogetherCard } = await import('../../../../apps/pwa/src/components/chat/blocks/TogetherCard');
      const blocks: any[] = [];
      pushToolCards(blocks, result, 'work_together');
      const restored = restorableChatMessages([{ role: 'tool', content: '', toolName: 'work_together', toolResult: JSON.stringify(result) }, { role: 'assistant', content: 'Choose the smaller launch.' }], Date.now());
      const restoredCard = restored[0]?.blocks?.find(block => block.kind === 'together');
      const card = blocks.find(block => block.kind === 'together');
      const root = createRoot(dom.window.document.getElementById('root')!);
      act(() => { root.render(createElement(TogetherCard, { card: card.card })); });
      const page = dom.window.document;
      const answer = page.querySelector('[data-together-answer]')?.textContent ?? '';
      const open = page.querySelector('[data-together-open]')?.textContent ?? '';
      const rows = [...page.querySelectorAll('[data-together-member]')];
      const folded = page.querySelectorAll('[data-together-words]').length === 0;
      const firstButton = rows[0]?.querySelector('button') as HTMLButtonElement | null;
      act(() => { firstButton?.click(); });
      const expanded = page.querySelector('[data-together-words]')?.textContent ?? '';
      const c1 = !!card && answer.includes('Choose the smaller launch.') && open.includes('final date') && rows.length === 3 && folded && expanded.includes('data favors');
      const progress = page.querySelector('[data-together-progress]')?.textContent ?? '';
      const c2 = progress.includes('Joon') && progress.includes('Waiting') && card.card.running === true;
      const missing = page.querySelector('[data-together-member="Sora"]')?.textContent ?? '';
      const reloaded = restoredCard?.kind === 'together' && restoredCard.card.answer === 'Choose the smaller launch.';
      ctx.recorder.event('pwa.together.done-when', { c1, c2, missing: missing.includes('Sora'), finishedContent: answer.includes('Choose the smaller launch.'), reloaded });
      if (!c1) return simWorldFailure(`C1 expected answer/open/three folded rows and expansion, observed ${answer} / ${open} / ${rows.length} / ${expanded}`);
      if (!c2) return simWorldFailure(`C2 expected running member status, observed ${progress}`);
      if (!missing.includes('Sora') || !missing.includes('Did not return')) return simWorldFailure(`E1 expected missing member row, observed ${missing}`);
      if (!reloaded) return simWorldFailure('C2 expected finished content after reload, but restored card was missing or changed');
      return { ok: true };
    } finally {
      for (const [name, descriptor] of Object.entries(originals)) Object.defineProperty(globalThis, name, descriptor);
    }
  },
}];
