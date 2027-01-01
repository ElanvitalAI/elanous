// Mobile app-build question: use the planning policy and the chat's real ACP answer handler.
import { createRequire } from 'node:module';
import { buildBoundedInterviewCard } from '../../../graph-runner/app-build/bounded-interview.js';
import { interviewQuestionRequest, interviewQuestionReply } from '../../../graph-runner/app-build/interview-question-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-QUESTION-REST-MOBILE-CARD',
  title: 'Mobile chat submits the four selected answers',
  async run(ctx) {
    const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
    const { AskQuestionSheet, AskQuestionSheetBody } = await import('../../../../apps/pwa/src/components/ask-user-question/AskQuestionSheet');
    const { Dialog } = await import('../../../../apps/pwa/src/components/ui/dialog');
    const { _resetDebugForwarderForTest } = await import('../../../../apps/pwa/src/lib/debug');
    const { createElement } = pwa('react');
    const { act, create } = pwa('react-test-renderer');
    const storage = () => { const values = new Map<string, string>(); return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } }; };
    const localStorage = storage();
    localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const globals = { window: Object.assign(new EventTarget(), { location: { href: 'http://device/app/chat/', search: '', hash: '' }, sessionStorage: storage(), localStorage, innerWidth: 390, setTimeout, clearTimeout, navigator: { platform: 'iPhone' } }), document: new EventTarget(), localStorage, IS_REACT_ACT_ENVIRONMENT: true };
    const original = Object.getOwnPropertyDescriptors(globalThis);
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    let inbound: ((payload: unknown) => Promise<unknown>) | undefined;
    const acp = { ready: Promise.resolve('mobile-question'), on: () => () => {}, onAny: () => () => {}, onRequest: (method: string, handler: (payload: unknown) => Promise<unknown>) => { if (method === 'elanous/ask/request') inbound = handler; return () => {}; }, close() {}, send: async () => ({ stopReason: 'end_turn' }) };
    const client = { fetchJson: async () => ({ items: [], projects: [], organs: [], messages: [] }), fetchResponse: async () => Response.json({ items: [], decisions: [] }), connectAcp: () => acp, voiceWsUrl: () => '', subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {} };
    const daemon = { client, sessionId: 'mobile-question', config: { baseUrl: 'http://device', provider: '', token: '' }, setSessionId() {}, setConfig() {} };
    let tree: any, sheet: any;
    try {
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(ChatLayout, { mobileSimple: true }))); });
      if (!inbound) return simWorldFailure('Expected chat question handler; observed none');
      const card = buildBoundedInterviewCard({ ask: 'Build a booking app', assumptions: [] });
      const request = interviewQuestionRequest(card);
      let reply!: Promise<any>;
      await act(async () => { reply = inbound!({ id: 'mobile-ask', request }); });
      const props = tree.root.findByType(AskQuestionSheet).props;
      if (!props.request) return simWorldFailure('Expected mobile question card; observed no request');
      // The real dialog uses a portal; render its body with the actual chat callbacks.
      await act(async () => { sheet = create(createElement(Dialog, { open: false }, createElement(AskQuestionSheetBody, props))); });
      for (const label of ['People with the link', 'Personal information such as names and phone numbers', 'Yes starting with test payments', 'Always']) {
        const button = sheet.root.findAll((node: any) => node.type === 'button' && node.props.role === 'radio').find((node: any) => node.findAll((child: any) => child.type === 'span' && child.children.includes(label)).length > 0);
        if (!button) return simWorldFailure(`Expected choice ${label}; observed missing`);
        await act(async () => { button.props.onClick(); });
      }
      const submit = sheet.root.findAll((node: any) => node.type === 'button' && (node.children.includes('Create as is') || node.children.includes('이대로 만들기')))[0];
      if (!submit) return simWorldFailure('Expected Create as is button; observed missing', 'Expected Create as is button; observed missing');
      await act(async () => { submit.props.onClick(); });
      const answer = await reply;
      const selected = interviewQuestionReply(card, answer);
      const expected = { kind: 'answered', selectedOptions: { audience: 'link', data: 'personal', payments: 'test', availability: 'always' } };
      if (JSON.stringify(selected) !== JSON.stringify(expected)) return simWorldFailure(`Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(selected)}`);
      ctx.recorder.event('mobile.question.submitted', { selected });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Mobile question failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (sheet) await act(async () => sheet.unmount());
      if (tree) await act(async () => tree.unmount());
      _resetDebugForwarderForTest();
      for (const key of Object.keys(globals)) { if (original[key]) Object.defineProperty(globalThis, key, original[key]); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
