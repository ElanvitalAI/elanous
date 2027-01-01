// WORK-PART-CHAT — «예약도 받게 해 줘» in a chat that has a page: the real tool door, the real folder and rules, in the scene's own universe.
import { createRequire } from 'node:module';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { asksToTake } from '../../../works/asks.js';
import { pageOfChat } from '../../../works/chat-part.js';
import { readPage, readWork } from '../../../works/works.js';
import { slotsFor, type BookingPart } from '../../../works/parts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react');
const { create, act } = pwa('react-test-renderer') as { create: (element: unknown, options?: unknown) => any; act: (fn: () => unknown) => Promise<void> };
const { ChatMessageView } = await import('../../../../apps/pwa/src/components/chat/ChatMessage.js');
const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');

async function chatCard(ctx: { universeRoot: string }, workId: string): Promise<any> {
  const client = new DaemonClient({ baseUrl: '', token: '', provider: '' });
  client.fetchResponse = async (path: string, init?: RequestInit): Promise<Response> => {
    const res = await fetchWorks(ctx.universeRoot, path, init);
    return new Response(res.text, { status: res.status, headers: res.body ? { 'content-type': 'application/json' } : {} });
  };
  client.fetchJson = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetchWorks(ctx.universeRoot, path, init);
    if (res.status >= 400) throw new Error(`${res.status} ${path} ${res.text}`);
    return JSON.parse(res.text) as T;
  };
  Object.assign(client, { fetchResponse: client.fetchResponse, fetchJson: client.fetchJson });

  // This is the browser boundary of the rendered WorkPageCard. The frame's
  // window is synthetic (the device is local), while React and the card's
  // postMessage listener are the shipped UI code.
  const listeners: Array<(event: MessageEvent) => void> = [];
  const frameWindow = { postMessage: () => {} } as unknown as Window;
  const previousWindow = (globalThis as { window?: unknown }).window;
  const previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { window?: unknown }).window = {
    addEventListener: (_name: string, listener: (event: MessageEvent) => void) => { listeners.push(listener); },
    removeEventListener: (_name: string, listener: (event: MessageEvent) => void) => {
      const i = listeners.indexOf(listener); if (i >= 0) listeners.splice(i, 1);
    },
  };
  (globalThis as { document?: unknown }).document = { querySelectorAll: () => [] };
  const frameNode = { contentWindow: frameWindow };
  let tree: any;
  try {
    await act(async () => {
      tree = create(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'owner', setSessionId: () => {}, setConfig: () => {} } },
        createElement(ChatMessageView, { message: { id: 'work-card', role: 'assistant', text: `\`\`\`elanous-work
${workId}
\`\`\``, blocks: [{ kind: 'text', text: `\`\`\`elanous-work
${workId}
\`\`\`` }], timestamp: 0 } })), {
        createNodeMock: (element: any) => {
          if (element.type === 'iframe') return frameNode;
          if (element.type === 'div' && element.props?.['data-elanous-work-card']) {
            return { querySelector: () => null, querySelectorAll: (selector: string) => selector === 'iframe' ? [frameNode] : [] };
          }
          return {};
        },
      });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const restore = () => {
      if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = previousWindow;
      if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = previousDocument;
    };
    return {
      root: tree.root,
      toJSON: () => tree.toJSON(),
      submit: async (message: Record<string, unknown>) => {
        for (const listener of [...listeners]) listener({ source: frameWindow, data: message } as MessageEvent);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      },
      close: async () => { await act(async () => tree.unmount()); restore(); },
    };
  } catch (error) {
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = previousWindow;
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = previousDocument;
    throw error;
  }
}

async function fetchWorks(root: string, path: string, init?: RequestInit, authorize: (req: Request) => boolean = () => true): Promise<{ status: number; text: string; body: unknown }> {
  const { handleWorks } = await import('../../../nexus/api/works-route.js');
  const res = await handleWorks(new Request(`http://app${path}`, init), { authorize, root });
  const text = await res.text();
  return { status: res.status, text, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
}

const PAGE = '<!doctype html><html lang="ko"><head><title>해온 헤어</title></head><body><main><h1>해온 헤어</h1></main><footer>끝</footer></body></html>';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-PART-CHAT',
  title: 'Bookings asked for in a chat go into the page of that chat, and the chat shows it even when the model writes nothing',
  async run(ctx) {
    const priorConfig = getElanousConfigDirOverride();
    const priorConfigSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot, 'flag');
    const messages: { role: string; content: string }[] = [{ role: 'user', content: '우리 미용실 홈페이지 만들어 줘' }, { role: 'assistant', content: `\`\`\`html-page
${PAGE}
\`\`\`` }];
    const line = '예약도 받게 해 줘';
    if (!asksToTake(line) || asksToTake('호텔 예약해 줘')) return simWorldFailure('the line went to the wrong road', line);

    // The model's answer is the only synthetic boundary. The turn itself goes
    // through the shipped daemon runtime, its registered PagePart tool, and
    // the runtime's withWorkShown chat adapter.
    const history = new DaemonSessionHistory();
    const sessionId = 'work-part-chat-owner';
    history.register(sessionId, messages.map((message) => ({ role: message.role as 'user' | 'assistant', content: message.content })));
    const run = createDaemonRunTurn(history, { tools: 'chat', toolCwd: ctx.universeRoot });
    const savedEnv = Object.fromEntries(['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL'].map((key) => [key, process.env[key]]));
    const bookingArgs = { kind: 'booking', title: '예약', services: [{ name: '펌', minutes: 120 }] }; // 출처: #56621 · sample values
    const requestArgs = { kind: 'request', title: '문의' };
    const turn = async (text: string, args: Record<string, unknown>): Promise<void> => {
      process.env.ELANOUS_LLM_MODE = 'fake';
      process.env.ELANOUS_TEST_FAKE_LLM = '1';
      process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER = '1';
      process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = '처리했습니다.';
      process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: text, name: 'PagePart', args });
      await run({ sessionId, cwd: ctx.universeRoot, codexArgs: [], userText: text, promptBlocks: [{ type: 'text', text }], audience: 'operator', isAborted: () => false,
        push: async () => {}, pushWithMeta: async () => {}, pushToolCall: async () => {}, pushToolResult: async () => {}, pushSessionUpdate: async () => {}, pushUsage: async () => {}, requestApproval: async () => 'allow-once' } as AcpTurnContext);
    };
    try {
      await turn(line, bookingArgs);
      // The daemon runtime's production wrapper appends the shown-work block
      // after the tool result even when the model's final text says nothing.
      const shown = pageOfChat(history.get(sessionId));
      if (!shown) return simWorldFailure('the daemon turn did not show the PagePart work', `expected an elanous-work block in ${JSON.stringify(history.get(sessionId))}`);
      if (!shown || !('work' in shown)) return simWorldFailure('the chat showed no page with a part', `expected elanous-work block, observed ${JSON.stringify(shown)}`);
      const cardCheck = await fetchWorks(ctx.universeRoot, `/v1/works/${encodeURIComponent(shown.work)}`);
      if (cardCheck.status !== 200) return simWorldFailure('the saved work could not be opened by the card route', `expected 200, observed ${cardCheck.status}: ${cardCheck.text}`);
      const card = await chatCard(ctx, shown.work);
      const cards = card.root.findAll((node: any) => node.props?.['data-elanous-work-card'] === shown.work);
      if (cards.length !== 1) return simWorldFailure('ChatMessage did not render one WorkPageCard for the shown work', `expected 1 card for ${shown.work}, observed ${cards.length}; tree ${JSON.stringify(card.toJSON()).slice(0, 1200)}`);
      const frames = card.root.findAll((node: any) => node.type === 'iframe' && typeof node.props?.srcDoc === 'string');
      if (!frames.some((node: any) => node.props.srcDoc.includes('data-part='))) return simWorldFailure('WorkPageCard did not put the part into its page frame', 'expected data-part in the rendered frame, observed no part marker');

      // The rendered owner card submits a real page-shaped booking through its
      // message door, rather than calling WorkInbox or the route directly.
      const savedWork = readWork(ctx.universeRoot, shown.work)!;
      const bookingPart = savedWork.parts.find((part): part is BookingPart => part.kind === 'booking');
      if (!bookingPart) return simWorldFailure('the booking part was not saved', `saved parts: ${savedWork.parts.map((part) => part.kind).join(',')}`);
      let day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
      for (let i = 0; i < 7 && !slotsFor(bookingPart, bookingPart.services[0]!.id, day, '14:00', bookingPart.resources[0]!); i += 1) day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const slots = slotsFor(bookingPart, bookingPart.services[0]!.id, day, '14:00', bookingPart.resources[0]!);
      if (!slots?.length) return simWorldFailure('the saved booking part had no slot for the card submission', `day ${day}`);
      await card.submit({ type: 'elanous-part', n: 1, call: 'send', part: bookingPart.id, id: 'owner-card-1', content: { service: bookingPart.services[0]!.id, fields: { name: '카드 손님', phone: '01012345678' } }, slots });
      const ownerEntries = (await fetchWorks(ctx.universeRoot, `/v1/works/${encodeURIComponent(shown.work)}/entries`)).body as { entries?: Array<{ id: string }> };
      if (!ownerEntries.entries?.some((entry) => entry.id === 'owner-card-1')) return simWorldFailure('the rendered owner card did not show its saved booking', `expected owner-card-1 in ${JSON.stringify(ownerEntries)}`);
      if ((await fetchWorks(ctx.universeRoot, `/v1/works/${encodeURIComponent(shown.work)}/entries`, undefined, () => false)).status !== 401) return simWorldFailure('the booking list was not owner-only', 'expected an unauthorized other-window read to be rejected');
      await card.close();

      // Bad model values must be rejected by the real PagePart/parts door and
      // must not mutate either the work or the page.
      const beforeBadWork = JSON.stringify(readWork(ctx.universeRoot, shown.work));
      const beforeBadPage = readPage(ctx.universeRoot, shown.work);
      const badLine = '예약 설정을 잘못 보내 줘';
      await turn(badLine, { ...bookingArgs, services: [{ name: '펌', minutes: 0 }] });
      if (JSON.stringify(readWork(ctx.universeRoot, shown.work)) !== beforeBadWork || readPage(ctx.universeRoot, shown.work) !== beforeBadPage) return simWorldFailure('invalid model values changed the chat page', `expected unchanged work/page, observed ${JSON.stringify(readWork(ctx.universeRoot, shown.work))}`);

      await turn('문의도 받게 해 줘', requestArgs);
      const work = readWork(ctx.universeRoot, shown.work)!;
      const page = readPage(ctx.universeRoot, shown.work);
      const placed = work.parts.filter((p) => page.includes(`data-part="${p.id}"`)).length;
      ctx.recorder.event('work.chat', { parts: work.parts.map((p) => p.kind), placed, sameWork: JSON.stringify(pageOfChat(history.get(sessionId))) === JSON.stringify(shown), cardBooking: 'owner-card-1', invalidUnchanged: true });
      if (work.parts.map((p) => p.kind).join() !== 'booking,request' || placed !== 2) return simWorldFailure('a part is missing in the page', `${work.parts.length} parts · ${placed} placed`);
      if (JSON.stringify(pageOfChat(history.get(sessionId))) !== JSON.stringify(shown)) return simWorldFailure('the second ask made another page', JSON.stringify(pageOfChat(history.get(sessionId))));
      return { ok: true };
    } finally {
      await Promise.resolve();
      for (const [key, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      if (priorConfig === undefined) resetElanousConfigDir();
      else setElanousConfigDir(priorConfig, priorConfigSource);
    }
  },
}];
