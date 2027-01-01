// Mobile app-build question: use the planning policy and the chat's real ACP answer handler.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { interviewQuestionRequest, interviewQuestionReply } from '../../../graph-runner/app-build/interview-question-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const diagrams: Record<string, string> = {
  context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
  dataModel: '```mermaid\nerDiagram\n BOOKING {\n string id PK\n }\n```',
  sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST book\n API-->>Browser: Booked\n```',
};
const architecture = {
  testStrategyTitle: 'Test strategy',
  testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate booking round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
  markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nConcrete synthetic ${key}${diagrams[key] ? `\n${diagrams[key]}` : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'),
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete synthetic ${key}`])),
};
const plan = {
  plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, index) => ({
    path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`,
    purpose: role,
    role,
    dependsOn: index ? ['ARCHITECTURE.md'] : [],
  })),
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-QUESTION-REST-PHONE-CREATION',
  title: 'Phone answers the app-build questions and continues creation',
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
      let raised!: (card: any) => void;
      const cardReady = new Promise<any>(resolve => { raised = resolve; });
      const registry = createSourcePlanningRegistry({
        callLLM: async prompt => ({ text: JSON.stringify(prompt.includes('Stage: assumptions.')
          ? { assumptions: [{ statement: 'assumed: Simple booking form', source: 'assumed' }] }
          : prompt.includes('Stage: architecture.') ? architecture : plan), provider: 'fixture', model: 'fixture' }),
        interview: { askUser: async card => {
          raised(card);
          return interviewQuestionReply(card, await inbound!({ id: 'mobile-ask', request: interviewQuestionRequest(card) }) as any);
        } },
      });
      const run = runGraph(graph, { input: { ask: 'Build a booking app' }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: join(ctx.universeRoot, 'phone-creation'), capabilityProviders: registry } });
      await cardReady;
      await act(async () => {});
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
      const state = await run;
      const entry = (parse(readFileSync(graph, 'utf8')) as { entry: string }).entry;
      const first = state.nodes.find(node => node.nodeId === entry);
      const raw = first?.output;
      const output = (typeof raw === 'string' ? JSON.parse(raw) : raw) as any;
      const expected = { audience: 'link', data: 'personal', payments: 'test', availability: 'always' };
      if (state.status !== 'done' || !state.nodes.some(node => node.nodeId === first?.resumeNextNode && node.ok) || JSON.stringify(output?.result?.interviewSelections) !== JSON.stringify(expected)) {
        return simWorldFailure(`Expected completed creation plan with ${JSON.stringify(expected)}; observed ${JSON.stringify({ status: state.status, nodes: state.nodes })}`);
      }
      const selected = output.result.interviewSelections;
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
