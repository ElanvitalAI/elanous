import { createRequire } from 'node:module';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-QUESTION-CARD-IN-CHAT-REST-E1',
  title: 'Recommended answers are sent once and shown in chat',
  async run(ctx) {
    const { ChatLayout } = await import('../../../../apps/pwa/src/components/chat/ChatLayout');
    const { ChatHistory } = await import('../../../../apps/pwa/src/components/chat/ChatHistory');
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
    const { AskQuestionSheet, AskQuestionSheetBody } = await import('../../../../apps/pwa/src/components/ask-user-question/AskQuestionSheet');
    const { Dialog } = await import('../../../../apps/pwa/src/components/ui/dialog');
    const { _resetDebugForwarderForTest } = await import('../../../../apps/pwa/src/lib/debug');
    const { createElement } = pwa('react');
    const { act, create } = pwa('react-test-renderer');
    const storage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } }; };
    const localStorage = storage(); localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const globals = { window: Object.assign(new EventTarget(), { location: { href: 'http://device/app/chat/', search: '', hash: '' }, sessionStorage: storage(), localStorage, innerWidth: 1200, setTimeout, clearTimeout, navigator: { platform: 'Win32' } }), document: new EventTarget(), localStorage, IS_REACT_ACT_ENVIRONMENT: true };
    const original = Object.getOwnPropertyDescriptors(globalThis);
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    let inbound: ((payload: unknown) => Promise<unknown>) | undefined;
    const acp = { ready: Promise.resolve('sim-question'), on: () => () => {}, onAny: () => () => {}, onRequest: (method: string, handler: (payload: unknown) => Promise<unknown>) => { if (method === 'elanous/ask/request') inbound = handler; return () => {}; }, close() {}, send: async () => ({ stopReason: 'end_turn' }) };
    const client = { fetchJson: async () => ({ items: [], projects: [], organs: [], messages: [] }), fetchResponse: async () => Response.json({ items: [], decisions: [] }), connectAcp: () => acp, voiceWsUrl: () => '', subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {} };
    const daemon = { client, sessionId: 'sim-question', config: { baseUrl: 'http://device', provider: '', token: '' }, setSessionId() {}, setConfig() {} };
    let tree: any, sheet: any;
    try {
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(ChatLayout))); });
      if (!inbound) return simWorldFailure('chat request handler missing', 'chat request handler missing');
      let reply!: Promise<unknown>;
      await act(async () => { reply = inbound!({ id: 'ask-1', request: { questions: [{ id: 'tone', header: 'Tone', question: 'Which?', recommendedIndex: 1, options: [{ label: 'Formal', description: 'A' }, { label: 'Casual', description: 'B' }] }] } }); });
      const props = tree.root.findByType(AskQuestionSheet).props;
      let submits = 0;
      await act(async () => { sheet = create(createElement(Dialog, { open: false }, createElement(AskQuestionSheetBody, { ...props, onSubmit: (answer: unknown) => { submits++; props.onSubmit(answer); } }))); });
      const button = sheet.root.findAll((n: any) => n.type === 'button' && n.children.includes('Use recommended answers'))[0];
      if (!button) return simWorldFailure('recommendation button missing', 'recommendation button missing');
      await act(async () => { button.props.onClick(); button.props.onClick(); });
      // A queued stale callback must not append another receipt after the request settled.
      await act(async () => { props.onSubmit({ answers: { tone: 'Casual' }, answeredBy: 'agent' }); });
      if (submits !== 1 || JSON.stringify(await reply) !== JSON.stringify({ answers: { tone: 'Casual' }, answeredBy: 'agent' })) return simWorldFailure('wrong or duplicate recommended answer', 'wrong or duplicate recommended answer');
      const messages = tree.root.findByType(ChatHistory).props.messages;
      if (messages.filter((message: { text: string }) => message.text === 'Recommended answers used').length !== 1) return simWorldFailure('recommended answer indication missing or duplicated', 'recommended answer indication missing or duplicated');
      ctx.recorder.event('question.recommended.double-press', { sent: 1, indicator: 1 });
      let nextReply!: Promise<unknown>;
      const expiresAt = new Date(Date.now() + 100).toISOString();
      await act(async () => { nextReply = inbound!({ id: 'ask-2', request: { expiresAt, questions: [{ id: 'tone', header: 'Tone', question: 'Which?', recommendedIndex: 1, options: [{ label: 'Formal', description: 'A' }, { label: 'Casual', description: 'B' }] }] } }); });
      const expiryProps = tree.root.findByType(AskQuestionSheet).props;
      await act(async () => { sheet.unmount(); sheet = create(createElement(Dialog, { open: false }, createElement(AskQuestionSheetBody, expiryProps))); });
      const lateClick = sheet.root.findAll((n: any) => n.type === 'button' && n.children.includes('Use recommended answers'))[0]?.props.onClick;
      if (!lateClick) return simWorldFailure('expiry recommendation button missing', 'expiry recommendation button missing');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
      const nextResult = await nextReply;
      if (JSON.stringify(nextResult) !== JSON.stringify({ answers: { tone: 'Casual' }, answeredBy: 'agent' })) return simWorldFailure('expiry did not submit recommended answer once', 'expiry did not submit recommended answer once');
      const afterExpiry = tree.root.findByType(ChatHistory).props.messages;
      if (afterExpiry.filter((message: { text: string }) => message.text === 'Recommended answers used').length !== 2) return simWorldFailure('expiry provenance indication missing or duplicated', 'expiry provenance indication missing or duplicated');
      await act(async () => { lateClick(); });
      if (tree.root.findByType(ChatHistory).props.messages.filter((message: { text: string }) => message.text === 'Recommended answers used').length !== 2) return simWorldFailure('post-expiry click duplicated indication', 'post-expiry click duplicated indication');
      ctx.recorder.event('question.recommended.expiry', { sent: 1, indicator: 1 });
      let manualReply!: Promise<unknown>;
      await act(async () => { manualReply = inbound!({ id: 'ask-3', request: { questions: [{ id: 'tone', header: 'Tone', question: 'Which?', options: [{ label: 'Formal', description: 'A' }, { label: 'Casual', description: 'B' }] }] } }); });
      await act(async () => { tree.root.findByType(AskQuestionSheet).props.onSubmit({ answers: { tone: 'Formal' } }); });
      if (JSON.stringify(await manualReply) !== JSON.stringify({ answers: { tone: 'Formal' } })) return simWorldFailure('manual answer changed', 'manual answer changed');
      if (tree.root.findByType(ChatHistory).props.messages.filter((message: { text: string }) => message.text === 'Recommended answers used').length !== 2) return simWorldFailure('manual answer incorrectly marked recommended', 'manual answer incorrectly marked recommended');
      ctx.recorder.event('question.manual.preserved', { answer: 'Formal' });
      const { buildBoundedInterviewCard, runBoundedInterview } = await import('../../../graph-runner/app-build/bounded-interview');
      const { interviewQuestionRequest, interviewQuestionReply } = await import('../../../graph-runner/app-build/interview-question-adapter');
      const { coerceAskResult } = await import('../../../acp/ask-extensions');
      const card = buildBoundedInterviewCard({ ask: 'Make a simple journal', assumptions: [] });
      let cardReply!: Promise<unknown>;
      await act(async () => { cardReply = inbound!({ id: 'app-card', request: interviewQuestionRequest(card) }); });
      const section = () => tree.root.findAll((node: any) => node.props['data-elanous-app-question-card'] !== undefined)[0];
      if (!section()) return simWorldFailure('app question card visible in chat', 'expected app question card; observed none');
      const selected: Record<string, string> = {};
      for (const question of card.questions) {
        const option = question.options[0]!;
        const field = section().findAll((node: any) => node.type === 'fieldset').find((node: any) => node.findAll((child: any) => child.type === 'legend' && child.children.includes(question.prompt)).length);
        const button = field?.findAll((node: any) => node.type === 'button').find((node: any) => node.children.includes(option.label));
        if (!button) return simWorldFailure('question option available', `expected ${question.id} option ${option.label}; observed ${JSON.stringify(section().props.children)}`);
        await act(async () => button.props.onClick());
        selected[question.id] = option.id;
      }
      const send = section().findAll((node: any) => node.type === 'button').find((node: any) => node.children.includes('Build with these choices'));
      if (!send || send.props.disabled) return simWorldFailure('completed app card can be sent', `expected enabled send; observed ${send ? 'disabled' : 'missing'}`);
      await act(async () => send.props.onClick());
      const raw = await cardReply;
      const expected = { kind: 'answered', selectedOptions: selected };
      const actual = interviewQuestionReply(card, coerceAskResult(raw));
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('app card choices reach planning', `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}`);
      const resolution = await runBoundedInterview({ ask: 'Make a simple journal', card, askUser: async () => actual });
      for (const [id, value] of Object.entries(selected)) if (resolution.selections[id] !== value) return simWorldFailure('planning choices preserved', `expected ${id}=${value}; observed ${resolution.selections[id]}`);
      if (!section().findAll((node: any) => node.type === 'fieldset').every((field: any) => field.props.disabled)) return simWorldFailure('answered card read only', 'expected disabled fields; observed editable field');
      ctx.recorder.event('question.app-card.planning', { selected });
      return { ok: true as const };
    } finally {
      if (sheet) await act(async () => sheet.unmount());
      if (tree) await act(async () => tree.unmount());
      _resetDebugForwarderForTest();
      for (const key of Object.keys(globals)) { if (original[key]) Object.defineProperty(globalThis, key, original[key]); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
