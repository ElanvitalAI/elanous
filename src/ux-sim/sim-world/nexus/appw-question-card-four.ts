import { parse } from 'yaml';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { createAcpQuestionChannel } from '../../../acp/acp-surface-channels.js';
import { dispatchDaemonPluginRoute, resetDaemonPluginRoutesForTest } from '../../../boot/daemon-tools/plugin-routes.js';
import { createChildPluginRoutes } from '../../../cli/child-plugin-routes.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import type { AskUserQuestionRequest } from '../../../ask-user-question/types.js';
import type { BoundedInterviewCard, BoundedInterviewReply } from '../../../graph-runner/app-build/bounded-interview.js';
import { runtimeRoot } from '../../../instance/cli-bin.js';
import { buildBoundedInterviewCard } from '../../../graph-runner/app-build/bounded-interview.js';
import { loadAppQuestions } from '../../../app-questions/questions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
const page = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/components/${file}`, import.meta.url)));
type UiNode = { type: unknown; props: Record<string, any>; children: Array<UiNode | string>; findAll(predicate: (node: UiNode) => boolean): UiNode[] };

const prScenario: SimWorldScenario = {
  id: 'APPW-QUESTION-CARD-FOUR', title: 'Question policy is validated at the planning card',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'question-policy');
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    const policy = readFileSync(join(runtimeRoot(), 'graphs/policies/app-questions.yaml'), 'utf8');
    writeFileSync(join(root, 'graphs/policies/app-questions.yaml'), policy.replace('recommended: link', 'recommended: absent'));
    const previous = process.env.ELANOUS_RUNTIME_ROOT;
    try {
      const loaded = loadAppQuestions();
      const observed = loaded.questions.map(q => q.recommended).join(',');
      if (observed !== 'link,records,no,on,dozens') return simWorldFailure(`Expected recommended choices link,records,no,on,dozens; observed ${observed}`);
      process.env.ELANOUS_RUNTIME_ROOT = root;
      let error = 'no error';
      try { buildBoundedInterviewCard({ ask: '예약 앱 하나 만들어 줘', assumptions: [] }); }
      catch (e) { error = e instanceof Error ? e.message : String(e); }
      if (!error.includes('audience: recommended choice missing')) return simWorldFailure(`Expected audience: recommended choice missing; observed ${error}`);
      if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
      else process.env.ELANOUS_RUNTIME_ROOT = previous;
      const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
      const diagrams: Record<string, string> = {
        context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
        dataModel: '```mermaid\nerDiagram\n TICKET {\n string id PK\n }\n```',
        sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST reserve\n API-->>Browser: Reserved\n```',
      };
      const architecture = { testStrategyTitle: 'Test strategy', testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate reserve round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
        markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nConcrete synthetic ${key}${diagrams[key] ? '\n' + diagrams[key] : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'),
        sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete synthetic ${key}`])) };
      const plan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, index) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`, purpose: role, role, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) };
      async function run(ask: string, name: string, reply: BoundedInterviewReply | 'timeout') {
        const cards: BoundedInterviewCard[] = [];
        const registry = createSourcePlanningRegistry({
          callLLM: async prompt => ({ text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Simple layout', source: 'assumed' }] } : prompt.includes('Stage: architecture.') ? architecture : plan), provider: 'fixture', model: 'fixture' }),
          interview: { timeoutMs: 5, askUser: async card => { cards.push(card); return reply === 'timeout' ? await new Promise<BoundedInterviewReply>(() => {}) : reply; } },
        });
        const state = await runGraph(graph, { input: { ask }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, name), capabilityProviders: registry } });
        const node = Object.fromEntries(state.nodes.map(n => [n.nodeId, n.output])).assumptions;
        const parsed = (typeof node === 'string' ? JSON.parse(node) : node) as { result?: { interviewOutcome?: string; assumptions?: { source: string; statement: string }[]; assumptionsSealSha256?: string } } | undefined;
        return { status: state.status, cards, result: parsed?.result };
      }
      const booking = await run('예약 앱 하나 만들어 줘', 'booking', { kind: 'accept-recommended' });
      const friends = await run('친구들이랑 쓸 회비 정산 앱, 결제는 안 받아', 'friends', { kind: 'skip' });
      const self = await run('나만 쓸 가계부', 'self', { kind: 'skip' });
      const everyone = await run('누구나 쓸 예약 앱', 'everyone', { kind: 'answered', selectedOptions: { concurrency: 'surge' } });
      const transportRequests: AskUserQuestionRequest[] = [];
      const transportRegistry = createSourcePlanningRegistry({
        callLLM: async prompt => ({ text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Simple layout', source: 'assumed' }] } : prompt.includes('Stage: architecture.') ? architecture : plan), provider: 'fixture', model: 'fixture' }),
        interview: { askQuestion: async request => { transportRequests.push(request); return { answers: { audience: 'Everyone', concurrency: 'A sudden surge' } }; } },
      });
      const transportState = await runGraph(graph, { input: { ask: 'Make a booking app' }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, 'transport'), capabilityProviders: transportRegistry } });
      const transportNode = Object.fromEntries(transportState.nodes.map(n => [n.nodeId, n.output])).assumptions;
      const transportOutput = (typeof transportNode === 'string' ? JSON.parse(transportNode) : transportNode) as { result?: { assumptions?: { source: string; statement: string }[] } } | undefined;
      const chatRequests: AskUserQuestionRequest[] = [];
      const chatRegistry = createSourcePlanningRegistry({ callLLM: async prompt => ({ text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Simple layout', source: 'assumed' }] } : prompt.includes('Stage: architecture.') ? architecture : plan), provider: 'fixture', model: 'fixture' }) });
      resetDaemonPluginRoutesForTest(options => createChildPluginRoutes({ ...options, graphDeps: { root: join(ctx.universeRoot, 'chat'), capabilityProviders: chatRegistry } }));
      let chat: unknown;
      try {
        chat = await dispatchDaemonPluginRoute('app_build_plan', { ask: 'Make a booking app' }, {
          cwd: ctx.universeRoot, signal: new AbortController().signal, sessionId: `synthetic-${ctx.seed}`, verifiedOwner: { id: 'synthetic-owner' },
          surfaceQuestionChannels: [{ name: 'acp', ask: async request => { chatRequests.push(request); return { answers: { audience: 'Everyone', concurrency: 'A sudden surge' } }; }, cancel: () => {} }],
        });
      } finally { resetDaemonPluginRoutesForTest(); }
      const sheetRequests: AskUserQuestionRequest[] = [];
      const dispatchSession: string[] = [];
      const sheetRegistry = createSourcePlanningRegistry({ callLLM: async prompt => ({ text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Simple layout', source: 'assumed' }] } : prompt.includes('Stage: architecture.') ? architecture : plan), provider: 'fixture', model: 'fixture' }) });
      resetDaemonPluginRoutesForTest(options => createChildPluginRoutes({ ...options, graphDeps: { root: join(ctx.universeRoot, 'sheet'), capabilityProviders: sheetRegistry } }));
      async function shipped(ask: string, session: string, answers: Record<string, string>, cancelled = false) {
        const channel = createAcpQuestionChannel(session, async (observedSession, payload) => {
          dispatchSession.push(observedSession);
          sheetRequests.push(payload.request);
          return { answers, ...(cancelled ? { cancelled: true } : {}) };
        });
        return await toolSurface('chat').dispatch('app_build_plan', { ask }, {
          cwd: ctx.universeRoot, signal: new AbortController().signal, sessionId: session,
          verifiedOwner: { id: 'synthetic-owner' }, surfaceQuestionChannels: [channel],
        });
      }
      let sheetBooking: unknown, sheetSelf: unknown, sheetFriends: unknown, sheetSkip: unknown, sheetTimeout: unknown, sheetDelegate: unknown;
      try {
        sheetBooking = await shipped('예약 앱 하나 만들어 줘', 'booking-session', { audience: '누구나', concurrency: '순간 폭주' });
        sheetSelf = await shipped('나만 쓸 가계부', 'self-session', {});
        sheetFriends = await shipped('친구들이랑 쓸 회비 정산 앱, 결제는 안 받아', 'friends-session', {});
        sheetSkip = await shipped('예약 앱 하나 만들어 줘', 'skip-session', {}, true);
        sheetDelegate = await shipped('예약 앱 만들어 줘 알아서 해 줘', 'delegate-session', {});
        // A fake outside clock makes the real 120-second question deadline expire immediately.
        const originalTimer = globalThis.setTimeout;
        try {
          globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => originalTimer(fn, delay === 120_000 ? 1 : delay, ...args)) as typeof setTimeout;
          const channel = createAcpQuestionChannel('timeout-session', async (observedSession, payload) => {
            dispatchSession.push(observedSession); sheetRequests.push(payload.request);
            return await new Promise<null>(() => {});
          });
          sheetTimeout = await toolSurface('chat').dispatch('app_build_plan', { ask: '예약 앱 하나 만들어 줘' }, {
            cwd: ctx.universeRoot, signal: new AbortController().signal, sessionId: 'timeout-session',
            verifiedOwner: { id: 'synthetic-owner' }, surfaceQuestionChannels: [channel],
          });
        } finally { globalThis.setTimeout = originalTimer; }
      } finally { resetDaemonPluginRoutesForTest(); }
      // The actual PWA chat and its ACP ask hook sit on the other side of a synthetic transport.
      const { DaemonContext } = page('providers/DaemonProvider.tsx');
      const { ChatLayout } = page('chat/ChatLayout.tsx');
      const { AskQuestionSheet } = page('ask-user-question/AskQuestionSheet.tsx');
      const kept = ['window', 'document', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
      const storageMap = new Map<string, string>();
      const storage = { getItem: (key: string) => storageMap.get(key) ?? null, setItem: (key: string, value: string) => { storageMap.set(key, value); }, removeItem: (key: string) => { storageMap.delete(key); } };
      let inbound: ((payload: unknown) => Promise<unknown>) | undefined;
      let clientAnswer: unknown;
      let clientResult: unknown;
      let clientMessage = '';
      let tree: { root: UiNode; unmount(): void } | undefined;
      const clientRegistry = createSourcePlanningRegistry({ callLLM: async prompt => ({ text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Simple layout', source: 'assumed' }] } : prompt.includes('Stage: architecture.') ? architecture : plan), provider: 'fixture', model: 'fixture' }) });
      resetDaemonPluginRoutesForTest(options => createChildPluginRoutes({ ...options, graphDeps: { root: join(ctx.universeRoot, 'pwa-client'), capabilityProviders: clientRegistry } }));
      try {
        Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
        Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { sessionStorage: storage, localStorage: storage, location: { search: '', href: 'http://pc.invalid/app/chat' }, history: { state: null, replaceState() {} } }) });
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
        Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible', querySelector: () => null, documentElement: { hasAttribute: () => false } }) });
        const acp = { ready: Promise.resolve('client-session'), on: () => () => {}, onAny: () => () => {}, close: () => {},
          onRequest: (method: string, handler: (payload: unknown) => Promise<unknown>) => { if (method === 'elanous/ask/request') inbound = handler; return () => { if (inbound === handler) inbound = undefined; }; },
          send: async (method: string, body: { prompt?: { text?: string }[] }) => {
            if (method !== 'session/prompt') return {};
            clientMessage = body.prompt?.[0]?.text ?? '';
            const channel = createAcpQuestionChannel('client-session', async (_session, payload) => {
              if (!inbound) throw new Error('PWA ask handler missing');
              clientAnswer = await inbound(payload);
              return clientAnswer as { answers: Record<string, string> };
            });
            clientResult = await toolSurface('chat').dispatch('app_build_plan', { ask: clientMessage }, { cwd: ctx.universeRoot, signal: new AbortController().signal, sessionId: 'client-session', verifiedOwner: { id: 'synthetic-owner' }, surfaceQuestionChannels: [channel] });
            return { stopReason: 'end_turn' };
          } };
        const client = { connectAcp: () => acp, voiceWsUrl: () => '', voiceCost: async () => ({}), sessionStoreEventsUrl: () => '',
          fetchJson: async () => ({ messages: [] }), fetchResponse: async () => Response.json({ items: [], decisions: [], seats: [], messages: [] }), subscribeChatEvents: () => () => {}, subscribeChatFeedbackEvents: () => () => {}, promptStream: async () => { throw new Error('unexpected HTTP fallback'); } };
        await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: 'http://pc.invalid', token: '', provider: 'fixture' }, sessionId: 'client-session', setSessionId() {}, setConfig() {} } }, createElement(ChatLayout))); });
        const input = tree!.root.findAll(node => typeof node.type === 'function' && typeof node.props.onAttached === 'function' && typeof node.props.onSubmit === 'function')[0];
        if (!input) return simWorldFailure('PWA chat input: expected available; observed missing');
        await act(async () => { void input.props.onSubmit('예약 앱 하나 만들어 줘'); });
        for (let i = 0; i < 400 && !tree!.root.findAll(node => node.type === AskQuestionSheet && node.props.request).length; i++) await act(async () => { await Bun.sleep(10); });
        const sheet = tree!.root.findAll(node => node.type === AskQuestionSheet && node.props.request)[0];
        if (!sheet) return simWorldFailure('PWA chat card: expected one; observed none');
        const request = sheet.props.request as AskUserQuestionRequest;
        if (request.questions.filter(q => !q.visibleWhen).length !== 4) return simWorldFailure(`PWA chat card: expected 4 primary questions; observed ${request.questions.filter(q => !q.visibleWhen).length}`);
        const { Dialog } = pwa(fileURLToPath(new URL('../../../../apps/pwa/src/components/ui/dialog.tsx', import.meta.url)));
        const { AskQuestionSheetBody } = page('ask-user-question/AskQuestionSheet.tsx');
        let sheetTree: { root: UiNode; toJSON(): unknown; unmount(): void } | undefined;
        await act(async () => { sheetTree = create(createElement(Dialog, { open: false }, createElement(AskQuestionSheetBody, { request, onSubmit: sheet.props.onSubmit, onCancel: sheet.props.onCancel, onChatAboutThis: sheet.props.onChatAboutThis }))); });
        try {
          const visible = () => JSON.stringify(sheetTree!.toJSON());
          if (visible().includes('동시에 몇 명이 사용하나요?')) return simWorldFailure('PWA conditional question: expected hidden before everyone; observed visible');
          const click = async (label: string) => {
            const button = sheetTree!.root.findAll(node => node.type === 'button' && node.props.role === 'radio').find(node => node.findAll(child => child.type === 'span' && child.children.includes(label)).length > 0);
            if (!button) throw new Error(`PWA choice expected ${label}; observed missing`);
            await act(async () => { button.props.onClick(); });
          };
          await click('누구나');
          if (!visible().includes('동시에 몇 명이 사용하나요?')) return simWorldFailure('PWA conditional question: expected visible after everyone; observed hidden');
          await click('예약·목록 같은 기록'); await click('아니요'); await click('켜져 있을 때만'); await click('순간 폭주');
          const submit = sheetTree!.root.findAll(node => node.type === 'button' && (node.children.includes('Submit') || node.children.includes('보내기')))[0];
          if (!submit) return simWorldFailure('PWA submit: expected available; observed missing');
          await act(async () => { submit.props.onClick(); });
        } finally { if (sheetTree) await act(async () => { sheetTree!.unmount(); }); }
        for (let i = 0; i < 400 && !clientResult; i++) await act(async () => { await Bun.sleep(10); });
        if (clientMessage !== '예약 앱 하나 만들어 줘') return simWorldFailure(`PWA chat input: expected 예약 앱 하나 만들어 줘; observed ${JSON.stringify(clientMessage)}`);
        if (!JSON.stringify(clientResult).includes('user: Interview choice: 동시에 몇 명이 사용하나요? -> 순간 폭주')) return simWorldFailure(`PWA returned seal: expected user concurrency answer; observed ${JSON.stringify(clientResult)}`);
      } finally {
        if (tree) await act(async () => { tree!.unmount(); });
        resetDaemonPluginRoutesForTest();
        for (const [name, descriptor] of kept) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); }
      }
      const timeout = await run('Make a booking app', 'timeout', 'timeout');
      const selected = await run('Make a booking app', 'selected', { kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } });
      const publicHoliday = await run('Make a public holiday booking app', 'public-holiday', { kind: 'skip' });
      const notEveryone = await run('Make a booking app', 'private', { kind: 'answered', selectedOptions: { audience: 'self', concurrency: 'surge' } });
      const checks: Array<[string, unknown, unknown]> = [
        ['shipped sessions', dispatchSession.join(','), 'booking-session,self-session,friends-session,skip-session,timeout-session'],
        ['shipped one card per event', sheetRequests.length, 5],
        ['shipped delegated request skips card', dispatchSession.includes('delegate-session'), false],
        ['shipped booking four primary', sheetRequests[0]?.questions.filter(q => !q.visibleWhen).map(q => q.id).join(','), 'audience,data,payments,availability'],
        ['shipped option counts', sheetRequests[0]?.questions.slice(0, 4).map(q => q.options.length).join(','), '3,4,2,2'],
        ['shipped booking recommended choices', sheetRequests[0]?.questions.slice(0, 4).map(q => q.options[q.recommendedIndex ?? -1]?.label).join('|'), '링크 받은 사람|예약·목록 같은 기록|아니요|켜져 있을 때만'],
        ['shipped everyone condition', sheetRequests[0]?.questions[4]?.visibleWhen?.audience, '누구나'],
        ['shipped everyone options', sheetRequests[0]?.questions[4]?.options.map(o => o.label).join('|'), '수십 명|수천 명|순간 폭주'],
        ['shipped chosen answers in seal data', JSON.stringify(sheetBooking).includes('user: Interview choice: 동시에 몇 명이 사용하나요? -> 순간 폭주'), true],
        ['shipped seal sha', /^[a-f0-9]{64}$/.test((sheetBooking as { planningSeal?: { sha256?: string } }).planningSeal?.sha256 ?? ''), true],
        ['shipped user audience provenance', (sheetBooking as { planningSeal?: { answers: { source: string; statement: string }[] } }).planningSeal?.answers.some(a => a.source === 'user' && a.statement === 'user: Interview choice: 누가 사용하나요? -> 누구나'), true],
        ['shipped skipped seal source', (sheetSkip as { planningSeal?: { answers: { source: string }[] } }).planningSeal?.answers.every(a => a.source === 'assumed'), true],
        ['shipped self questions', sheetRequests[1]?.questions.filter(q => !q.visibleWhen).length, 3],
        ['shipped self user assumption', JSON.stringify(sheetSelf).includes('user: 나만 씀'), true],
        ['shipped no payment questions', sheetRequests[2]?.questions.filter(q => !q.visibleWhen).length, 3],
        ['shipped no payment user assumption', JSON.stringify(sheetFriends).includes('user: 아니요'), true],
        ['shipped delegate recommendations', JSON.stringify(sheetDelegate).includes('assumed: Interview choice: 누가 사용하나요? -> 링크 받은 사람'), true],
        ['shipped timeout recommendations', (sheetTimeout as { planningSeal?: { answers: { statement: string }[] } }).planningSeal?.answers.slice(0, 4).map(a => a.statement.split(' -> ')[1]).join('|'), '링크 받은 사람|예약·목록 같은 기록|아니요|켜져 있을 때만'],
        ['shipped skip recommendations', (sheetSkip as { planningSeal?: { answers: { statement: string }[] } }).planningSeal?.answers.slice(0, 4).map(a => a.statement.split(' -> ')[1]).join('|'), '링크 받은 사람|예약·목록 같은 기록|아니요|켜져 있을 때만'],
        ['chat card count', chatRequests.length, 1],
        ['chat conditional visibility', chatRequests[0]?.questions[4]?.visibleWhen?.audience, 'Everyone'],
        ['chat graph completed', JSON.stringify(chat).includes('A sudden surge'), true],
        ['sheet transport status', transportState.status, 'done'],
        ['sheet transport count', transportRequests.length, 1],
        ['sheet conditional visibility', transportRequests[0]?.questions[4]?.visibleWhen?.audience, 'Everyone'],
        ['sheet recommendation', transportRequests[0]?.questions[4]?.recommendedIndex, 0],
        ['sheet answer mapping', transportOutput?.result?.assumptions?.some(a => a.source === 'user' && a.statement.includes('A sudden surge')), true],
        ['public holiday does not imply everyone', publicHoliday.cards[0]?.questions.map(q => q.id).join(','), 'audience,data,payments,availability'],
        ['booking status', booking.status, 'done'],
        ['booking cards', booking.cards.length, 1],
        ['booking questions', booking.cards[0]?.questions.map(q => q.id).join(','), 'audience,data,payments,availability'],
        ['booking recommendations', booking.cards[0]?.questions.map(q => q.recommendedOptionId).join(','), 'link,records,no,on'],
        ['booking choice counts', booking.cards[0]?.questions.map(q => q.options.length).join(','), '3,4,2,2'],
        ['no follow-up', booking.cards[0]?.noFollowUpAllowed, true],
        ['friends status', friends.status, 'done'],
        ['friends question count', friends.cards[0]?.questions.length, 3],
        ['friends no payments user-provided', friends.result?.assumptions?.some(a => a.source === 'user' && a.statement.includes('아니요')), true],
        ['self questions', self.cards[0]?.questions.length, 3],
        ['self user-provided', self.result?.assumptions?.some(a => a.source === 'user' && a.statement === 'user: 나만 씀'), true],
        ['everyone concurrency', everyone.cards[0]?.questions.map(q => q.id).join(','), 'data,payments,availability,concurrency'],
        ['everyone choices', everyone.cards[0]?.questions.find(q => q.id === 'concurrency')?.options.map(o => o.id).join(','), 'dozens,thousands,surge'],
        ['conditional question on original card', selected.cards[0]?.conditionalQuestions?.map(q => [q.question.id, q.when.audience, q.question.recommendedOptionId, q.question.options.map(o => o.id).join(',')]).map(parts => parts.join(':')).join(','), 'concurrency:everyone:dozens:dozens,thousands,surge'],
        ['conditional answer captured', selected.result?.assumptions?.some(a => a.source === 'user' && a.statement.includes('A sudden surge')), true],
        ['private conditional ignored', notEveryone.result?.assumptions?.some(a => a.statement.includes('at once')), false],
        ['conditional card count', selected.cards.length, 1],
        ['everyone answer source', everyone.result?.assumptions?.some(a => a.source === 'user' && a.statement.includes('순간 폭주')), true],
        ['timeout outcome', timeout.result?.interviewOutcome, 'timeout'],
        ['skip outcome', friends.result?.interviewOutcome, 'skip'],
        ['accept outcome', booking.result?.interviewOutcome, 'accept-recommended'],
        ['timeout recommended assumptions', timeout.result?.assumptions?.filter(a => a.source === 'assumed').slice(0, 4).map(a => a.statement.split(' -> ')[1]).join('|'), 'People with the link|Ordinary records such as bookings and lists|No|Only while the computer is on'],
        ['accept recommended assumptions', booking.result?.assumptions?.slice(0, 4).map(a => a.statement.split(' -> ')[1]).join('|'), '링크 받은 사람|예약·목록 같은 기록|아니요|켜져 있을 때만'],
        ['skip recommended assumptions', friends.result?.assumptions?.slice(0, 3).map(a => a.statement.split(' -> ')[1]).join('|'), '링크 받은 사람|예약·목록 같은 기록|켜져 있을 때만'],
        ['seal', /^[a-f0-9]{64}$/.test(everyone.result?.assumptionsSealSha256 ?? ''), true],
      ];
      for (const [label, actual, expected] of checks) if (actual !== expected) return simWorldFailure(`${label}: expected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}`);
      return await mainScenario.run(ctx);
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
      else process.env.ELANOUS_RUNTIME_ROOT = previous;
    }
  },
};

const mainGraph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const mainDiagrams: Record<string, string> = { context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```', dataModel: '```mermaid\nerDiagram\n TICKET {\n string id PK\n }\n```', sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST reserve\n API-->>Browser: Reserved\n```' };
const mainArchitecture = { testStrategyTitle: 'Test strategy', testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate reserve round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }], markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nConcrete synthetic ${key}${mainDiagrams[key] ? '\n' + mainDiagrams[key] : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'), sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete synthetic ${key}`])) };
const mainPlan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, index) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`, purpose: role, role, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) };
export const mainScenario: SimWorldScenario = {
  id: 'APPW-QUESTION-CARD-MAIN', title: 'One card with recommended architectural answers',
  async run(ctx) {
    try {
      async function run(ask: string, name: string, reply: BoundedInterviewReply | 'timeout') {
        let card: BoundedInterviewCard | undefined;
        const registry = createSourcePlanningRegistry({ callLLM: async prompt => ({ text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: A simple interface', source: 'assumed' }] } : prompt.includes('Stage: architecture.') ? mainArchitecture : mainPlan), provider: 'fixture', model: 'fixture' }), interview: { timeoutMs: 10, askUser: async c => { card = c; return reply === 'timeout' ? new Promise<BoundedInterviewReply>(() => {}) : reply; } } });
        const state = await runGraph(mainGraph, { input: { ask }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, name), capabilityProviders: registry } });
        const entry: unknown = (parse(readFileSync(mainGraph, 'utf8')) as { entry?: unknown }).entry;
        if (typeof entry !== 'string' || !entry) throw new Error('Graph entry is missing');
        const raw = state.nodes.find(n => n.nodeId === entry)?.output;
        const output = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { result?: { assumptions?: { statement: string; source: string }[]; interviewOutcome?: string; assumptionsSealSha256?: string } };
        return { status: state.status, nodes: state.nodes.map(n => ({ id: n.nodeId, output: n.output })), card, result: output?.result };
      }
      const check = (expected: string, condition: unknown, observed: unknown) => { if (!condition) throw new Error(`${expected}; observed ${JSON.stringify(observed)}`); };
      const plain = await run('예약 앱 하나 만들어 줘', 'plain', { kind: 'accept-recommended' });
      check('C1 expected completed graph and four questions', plain.status === 'done' && plain.card?.questions.length === 4, plain);
      check('C1 expected choices and one matching recommendation', plain.card!.questions.every(q => q.options.length >= 2 && q.options.length <= 4 && q.options.filter(o => o.id === q.recommendedOptionId).length === 1), plain.card!.questions);
      check('C1 expected conditional fifth only for public', plain.card?.conditionalQuestions?.length === 1 && plain.card.conditionalQuestions[0]?.when?.audience === 'everyone', plain.card);
      check('C2 expected one round and a seal', plain.card?.noFollowUpAllowed && /^[a-f0-9]{64}$/.test(plain.result?.assumptionsSealSha256 ?? ''), plain.result);
      for (const reply of [{ kind: 'skip' } as const, 'timeout' as const]) {
        const other = await run('예약 앱 하나 만들어 줘', String(reply === 'timeout' ? reply : reply.kind), reply);
        check('C2 expected same recommended assumptions for skip or timeout', JSON.stringify(other.result?.assumptions) === JSON.stringify(plain.result?.assumptions), other.result);
      }
      const personal = await run('나만 쓸 가계부', 'personal', { kind: 'accept-recommended' });
      check('E1 expected three questions and user 나만 씀', personal.card?.questions.length === 3 && personal.result?.assumptions?.some(a => a.source === 'user' && a.statement.includes('나만 씀')), personal);
      const friends = await run('친구들이랑 쓸 회비 정산 앱, 결제는 안 받아', 'friends', { kind: 'accept-recommended' });
      check('U1 expected payment omitted and marked user', friends.card?.questions.length === 3 && !friends.card.questions.some(q => q.id === 'payments') && friends.result?.assumptions?.some(a => a.source === 'user' && a.statement.includes('아니요')), friends);
      const publicRun = await run('예약 앱 하나 만들어 줘', 'public', { kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } });
      check('C1 C2 expected public and crowd user answers sealed', publicRun.result?.assumptions?.some(a => a.source === 'user' && a.statement.includes('순간 폭주')) && publicRun.result?.assumptions?.some(a => a.source === 'user' && a.statement.includes('누구나')), publicRun.result);
      ctx.recorder.event('app-questions.card', { questions: 4, conditional: 1 });
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.message : String(e)); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [prScenario];
