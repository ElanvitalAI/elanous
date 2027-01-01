// LIVE-EYES-WITHOUT-A-KEY — the real card and live daemon, with a made-up service and microphone.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';
import '../../../../apps/pwa/src/lib/testing/button-library-first';

const keys = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'SpeechRecognition'] as const;
const until = async (name: string, test: () => boolean) => {
  const deadline = Date.now() + 8000; // not-policy: scene patience
  while (!test()) { assert.ok(Date.now() < deadline, `expected ${name}; observed timeout`); await Bun.sleep(10); } // wait-reason: wait for the made-up service to answer
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-WITHOUT-A-KEY', title: 'The picture and sentence remain available without live talk',
  async run(ctx) {
    const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const dom = new JSDOM('<!doctype html><body><div data-hq-capture-chat><textarea></textarea></div><div id="r"></div></body>', { url: 'http://localhost/app/chat/', pretendToBeVisual: true });
    Object.defineProperty(dom.window.navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 Elanous/0.4.33 Electron/40' });
    Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: 'en-US' });
    dom.window.Element.prototype.getClientRects = (() => [{}]) as never;
    let mic: { say(text: string): void; stop(): void } | undefined;
    class Recognition {
      processLocally = false;
      onresult?: (e: unknown) => void; onend?: () => void;
      constructor() { mic = this; }
      start() {} abort() { this.onend?.(); } stop() { this.onend?.(); }
      say(text: string) { this.onresult?.({ results: [{ isFinal: true, 0: { transcript: text }, length: 1 }] }); }
    }
    for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : key === 'SpeechRecognition' ? Recognition : key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : (dom.window as unknown as Record<string, unknown>)[key] });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const { act, createElement, simCreateRoot } = await import('../../../../apps/pwa/src/lib/live-eyes/sim-react');
    const { LookAtThis } = await import('../../../../apps/pwa/src/components/look/LookAtThis');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
    const { AppRouterContext } = await import('../../../../apps/pwa/node_modules/next/dist/shared/lib/app-router-context.shared-runtime');
    const { LOOK_EVENT, LOOK_PICTURE_EVENT } = await import('../../../../apps/pwa/src/lib/look-at-this');
    const root = await simCreateRoot(dom.window.document.getElementById('r')!);
    const missing = world(join(ctx.universeRoot, `missing-${ctx.seed}`), { keyed: false });
    const sent: { words: string; pictures: number }[] = [];
    const send = async (_daemon: unknown, place: unknown, items: unknown[], words: string) => { sent.push({ words, pictures: items.length }); return { place, id: 'made-up-chat', answers: true }; };
    const daemon = { client: missing.client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'made-up-chat', setSessionId() {} };
    try {
      await act(async () => { root.render(createElement(AppRouterContext.Provider, { value: { push() {} } as never }, createElement(DaemonContext.Provider, { value: daemon as never }, createElement<NonNullable<Parameters<typeof LookAtThis>[0]>>(LookAtThis, { send: send as never })))); });
      const detail = { answer: '' };
      await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent(LOOK_EVENT, { detail })); });
      assert.match(detail.answer, /^take:/, `U1 expected a picture request; observed ${detail.answer}`);
      await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent(LOOK_PICTURE_EVENT, { detail: { id: detail.answer.slice(5), over: [], file: { mime: 'image/png', base64: btoa('picture') } } })); });
      await act(async () => { mic?.say('What is this?'); mic?.stop(); });
      const line = dom.window.document.querySelector('[data-el="live.needs-key"]')?.textContent ?? '';
      assert.match(line, /key/i, `C1 expected the required key; observed ${line}`);
      assert.match(line, /minute.*day/i, `C1 expected live price and daily limit; observed ${line}`);
      assert.equal((dom.window.document.querySelector('[data-el="look.words"]') as HTMLTextAreaElement).value, 'What is this?', `C1 expected spoken words; observed ${(dom.window.document.querySelector('[data-el="look.words"]') as HTMLTextAreaElement).value}; microphone ${!!mic}`);
      assert.equal(missing.posted.length, 0, `C1 expected no live service call; observed ${missing.posted.length}`);
      const beforeOffline = missing.replies.length;
      Object.defineProperty(dom.window.navigator, 'onLine', { configurable: true, value: false });
      await act(async () => { dom.window.dispatchEvent(new dom.window.Event('offline')); });
      assert.equal(dom.window.document.querySelector('[data-el="live.start"]'), null, 'E2 expected no live button offline; observed a live button');
      assert.equal(missing.replies.length, beforeOffline, `E2 expected no offline request; observed ${missing.replies.length - beforeOffline}`);
      Object.defineProperty(dom.window.navigator, 'onLine', { configurable: true, value: true });
      await act(async () => { dom.window.dispatchEvent(new dom.window.Event('online')); });
      await act(async () => { (dom.window.document.querySelector('[data-el="look.send"]') as HTMLElement).click(); });
      assert.deepEqual(sent, [{ words: 'What is this?', pictures: 1 }], `C1 expected one sentence and picture; observed ${JSON.stringify(sent)}`);
      const dropped = world(join(ctx.universeRoot, `drop-${ctx.seed}`));
      const talk = await dropped.press();
      try {
        await until('an opened session', () => talk.view().money !== null);
        dropped.service({ type: 'session.started' });
        dropped.service({ type: 'session.input_transcript.delta', delta: 'What is in this picture?' });
        talk.end('lost');
        assert.equal(talk.view().heard, 'What is in this picture?', `C2 expected last heard words; observed ${talk.view().heard}`);
      } finally { talk.end(); }
      ctx.recorder.event('desktop.live-eyes-without-a-key', { seed: ctx.seed });
      return { ok: true };
    } finally {
      await act(async () => root.unmount()); dom.window.close();
      for (const key of keys) { const old = saved[key]; if (old) Object.defineProperty(globalThis, key, old); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
