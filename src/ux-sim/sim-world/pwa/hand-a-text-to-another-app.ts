// The shipped answer component is the door; only the device sharing APIs are faked.
import { createRequire } from 'node:module';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const messageModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-A-TEXT-TO-ANOTHER-APP', title: 'Send an answer to another app',
  async run(ctx) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const previousFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    const globals = globalThis as Record<string, unknown>, oldAct = globals.IS_REACT_ACT_ENVIRONMENT;
    const { createElement } = requirePwa('react');
    const { create, act } = requirePwa('react-test-renderer');
    const { ChatMessageView } = await import(messageModule);
    let tree: any;
    const sent: unknown[] = [], copied: string[] = [];
    const clipboard = { writeText: async (text: string) => { copied.push(text); } };
    const phone = { language: 'en', userAgent: 'iPhone', platform: 'iPhone', clipboard, share: (data: unknown) => { sent.push(data); return Promise.resolve(); } };
    const message = { id: 'scene-answer', role: 'assistant', timestamp: 0, text: '# Title\n\n- Read [guide](https://example.com)' };
    try {
      for (const file of ['apps/pwa/src/components/chat/ChatMessage.tsx', 'apps/pwa/src/components/chat/ChatInput.tsx', 'apps/pwa/src/components/quick/QuickPage.tsx', 'apps/pwa/src/components/saved/SavedReader.tsx', 'apps/pwa/src/components/saved/HandOutButton.tsx', 'apps/pwa/src/lib/hand-out.ts']) ctx.readProduct(file);
      globals.IS_REACT_ACT_ENVIRONMENT = true;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: phone });
      await act(async () => { tree = create(createElement(ChatMessageView, { message, minimal: true })); });
      const buttons = tree.root.findAllByProps({ 'data-el': 'hand-out' });
      if (buttons.length !== 1) return simWorldFailure(`C1: expected one answer send button, saw ${buttons.length}`);
      await act(async () => { buttons[0].props.onClick(); if (sent.length !== 1) throw new Error('C1: sheet not opened during press'); });
      if (JSON.stringify(sent) !== JSON.stringify([{ text: 'Title\n\n- Read guide (https://example.com)' }])) return simWorldFailure('C1: sheet did not receive the expected plain text');
      await act(async () => tree.unmount()); tree = undefined;
      phone.share = () => Promise.reject(new DOMException('closed', 'AbortError'));
      await act(async () => { tree = create(createElement(ChatMessageView, { message, minimal: true })); });
      await act(async () => { tree.root.findByProps({ 'data-el': 'hand-out' }).props.onClick(); });
      if (copied.length !== 0 || tree.root.findAllByProps({ role: 'status' }).length !== 0) return simWorldFailure('E1: closing the sheet copied or showed a notice');
      await act(async () => tree.unmount()); tree = undefined;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', clipboard } });
      await act(async () => { tree = create(createElement(ChatMessageView, { message, minimal: true })); });
      await act(async () => { tree.root.findByProps({ 'data-el': 'hand-out' }).props.onClick(); });
      if (JSON.stringify(copied) !== JSON.stringify(['Title\n\n- Read guide (https://example.com)'])) return simWorldFailure('U1: computer did not copy the expected plain text');
      const notices = tree.root.findAllByProps({ role: 'status' });
      if (!notices.some((n: any) => n.children.join('') === 'Text copied. Paste it into another app.')) return simWorldFailure('U1: expected copied confirmation');
      await act(async () => tree.unmount()); tree = undefined;
      const { ChatInput } = await import('../../../../apps/pwa/src/components/chat/ChatInput.js');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { PhoneLook } = await import('../../../../apps/pwa/src/lib/phone-look.js');
      const client = { fetchResponse: async () => Response.json({ texts: [{ word: 'hello', text: '# Title\n\n- Read [guide](https://example.com)' }] }) };
      const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: '', setSessionId() {}, setConfig() {} };
      const quick = () => createElement(DaemonContext.Provider, { value: daemon }, createElement(PhoneLook, { value: true }, createElement(ChatInput, { onSubmit() {} })));
      sent.length = 0;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', share: (data: unknown) => { sent.push(data); return Promise.resolve(); }, clipboard } });
      await act(async () => { tree = create(quick()); });
      const rows = tree.root.findAllByProps({ 'data-quick-text': 'hello' });
      if (rows.length !== 1) return simWorldFailure(`C1 quick: expected one quick text, saw ${rows.length}`);
      await act(async () => { rows[0].findByProps({ 'data-el': 'hand-out' }).props.onClick(); if (sent.length !== 1) throw new Error('C1 quick: sheet not opened during press'); });
      if (JSON.stringify(sent) !== JSON.stringify([{ text: 'Title\n\n- Read guide (https://example.com)' }])) return simWorldFailure('C1 quick: sheet did not receive expected plain text');
      await act(async () => tree.unmount()); tree = undefined;
      copied.length = 0;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', clipboard } });
      await act(async () => { tree = create(quick()); });
      await act(async () => { tree.root.findByProps({ 'data-quick-text': 'hello' }).findByProps({ 'data-el': 'hand-out' }).props.onClick(); });
      if (JSON.stringify(copied) !== JSON.stringify(['Title\n\n- Read guide (https://example.com)'])) return simWorldFailure('C1 quick: computer did not copy expected plain text');
      if (!tree.root.findAllByProps({ role: 'status' }).some((n: any) => n.children.join('') === 'Text copied. Paste it into another app.')) return simWorldFailure('C1 quick: expected copied confirmation');
      await act(async () => tree.unmount()); tree = undefined;
      const expected = [{ text: 'Title\n\n- Read guide (https://example.com)' }];
      const storage = { getItem: () => null, setItem() {}, removeItem() {} };
      Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { origin: 'https://example.test', search: '' }, localStorage: storage, addEventListener() {}, removeEventListener() {} } });
      Object.defineProperty(globalThis, 'document', { configurable: true, value: { hidden: false, addEventListener() {}, removeEventListener() {}, activeElement: null, cookie: '', documentElement: { hasAttribute: () => false }, querySelector: () => null } });
      const { SavedReader } = await import('../../../../apps/pwa/src/components/saved/SavedReader.js');
      const thing = { id: 'one', kind: 'note', title: 'Title', body: message.text, note: '', savedAt: '2026-01-01T00:00:00Z', tags: [], state: 'here', links: [], back: [], from: [], went: [], perhaps: null };
      Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async () => Response.json({ thing }) });
      sent.length = 0;
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', share: (data: unknown) => { sent.push(data); return Promise.resolve(); }, clipboard } });
      const saved = () => createElement(SavedReader, { config: { baseUrl: 'https://example.test', token: '' }, id: 'one', onClose() {}, onOpen() {}, onAsk() {}, onAway() {} });
      await act(async () => { tree = create(saved()); });
      const savedButtons = tree.root.findAllByProps({ 'data-el': 'hand-out' });
      if (savedButtons.length !== 1) return simWorldFailure(`C1 saved: expected one send button, saw ${savedButtons.length}`);
      await act(async () => { savedButtons[0].props.onClick(); if (sent.length !== 1) throw new Error(`C1 saved: expected sheet during press, saw ${sent.length} calls`); });
      if (JSON.stringify(sent) !== JSON.stringify(expected)) return simWorldFailure(`C1 saved: expected plain text payload, saw ${JSON.stringify(sent)}`);
      await act(async () => tree.unmount()); tree = undefined;
      const { QuickPage } = await import('../../../../apps/pwa/src/components/quick/QuickPage.js');
      const { AppRouterContext } = requirePwa('next/dist/shared/lib/app-router-context.shared-runtime');
      const quickClient = { fetchResponse: async (path: string) => path === '/v1/quick/texts' ? Response.json({ texts: [{ word: 'hello', text: message.text }] }) : new Response(null, { status: 404 }), fetchJson: async () => ({}) };
      const quickDaemon = { ...daemon, client: quickClient };
      const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
      sent.length = 0;
      await act(async () => { tree = create(createElement(AppRouterContext.Provider, { value: router }, createElement(DaemonContext.Provider, { value: quickDaemon }, createElement(QuickPage)))); });
      const quickRows = tree.root.findAllByProps({ 'data-thing': 'texts:hello' });
      if (quickRows.length !== 1) return simWorldFailure(`C1 quick page: expected one text row, saw ${quickRows.length}`);
      const quickButtons = quickRows[0].findAllByProps({ 'data-el': 'hand-out' });
      if (quickButtons.length !== 1) return simWorldFailure(`C1 quick page: expected one send button, saw ${quickButtons.length}`);
      await act(async () => { quickButtons[0].props.onClick(); if (sent.length !== 1) throw new Error(`C1 quick page: expected sheet during press, saw ${sent.length} calls`); });
      if (JSON.stringify(sent) !== JSON.stringify(expected)) return simWorldFailure(`C1 quick page: expected plain text payload, saw ${JSON.stringify(sent)}`);
      ctx.recorder.event('check', { C1: true, E1: true, U1: true, quick: true, saved: true, quickPage: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(`scene failed: ${String(error)}`); }
    finally {
      if (tree) await act(async () => tree.unmount());
      if (previous) Object.defineProperty(globalThis, 'navigator', previous); else Reflect.deleteProperty(globalThis, 'navigator');
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
      if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument); else Reflect.deleteProperty(globalThis, 'document');
      if (previousFetch) Object.defineProperty(globalThis, 'fetch', previousFetch); else Reflect.deleteProperty(globalThis, 'fetch');
      globals.IS_REACT_ACT_ENVIRONMENT = oldAct;
    }
  },
}];
