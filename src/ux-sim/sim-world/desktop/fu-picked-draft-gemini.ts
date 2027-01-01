// FU-PICKED-DRAFT-GEMINI — exercise both the real chat path and Gemini adapter with only the remote endpoint scripted.
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { _resetKeyCacheForTests } from '../../../config.js';
import { answerFailureWords, failureKindOf } from '../../../acp/turn-failure-words.js';
import { parsePromptSseStream } from '../../../../apps/pwa/src/lib/daemon-client.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: object) => unknown };
const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (element: unknown) => string };
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { PAGE_DRAFTS, pageDraftOf, pickedDraftLine } from '../../../design/page-drafts.js';
import { withPageTurn } from '../../../design/picked-draft-turn.js';
import { GeminiProvider } from '../../../llm.js';
import { handlePromptStreamPost } from '../../../nexus/api/meta-api.js';
import { getUserConfig, runWithUserConfigSnapshot } from '../../../user-config.js';
import { setUserConfigOverlay } from '../../../user-config/reader.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import * as acp from '@agentclientprotocol/sdk';
import { runAcpServer } from '../../../acp/server.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const cafeAnswer = 'Here is your cafe.\n\n```html-page\n<!doctype html><html><head><title>Sand Cafe</title></head><body><h1>Sand Cafe</h1></body></html>\n```';
const salonAnswer = 'Here is your page.\n\n```html-page\n<!doctype html><html><head><title>Salon</title></head><body><h1>Salon</h1></body></html>\n```';

let scenarioRunLock: Promise<void> = Promise.resolve();

async function withScenarioRunLock<T>(run: () => Promise<T>): Promise<T> {
  const previous = scenarioRunLock;
  let release!: () => void;
  scenarioRunLock = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try {
    return await run();
  } finally {
    release();
  }
}

async function runMainGeminiChecks(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const oldFetch = globalThis.fetch;
  const oldKey = process.env.GEMINI_API_KEY;
  const oldMode = process.env.ELANOUS_LLM_MODE;
  const requests: Array<Record<string, any>> = [];
  let refused = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = init?.body ?? (input instanceof Request ? await input.text() : '');
    const body = JSON.parse(String(raw)) as Record<string, any>;
    requests.push(body);
    if (refused) return new Response(JSON.stringify({ error: { message: 'provider refused request' } }), { status: 400 });
    if (body.tools?.some((tool: any) => Array.isArray(tool.functionDeclarations) && tool.functionDeclarations.length === 0) || (Array.isArray(body.tools) && body.tools.length === 0)) {
      return new Response(JSON.stringify({ error: { message: 'empty tools rejected' } }), { status: 400 });
    }
    return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: salonAnswer }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    // The runner defaults to a fake provider; this scene scripts the Gemini network instead.
    process.env.ELANOUS_LLM_MODE = 'real';
    process.env.GEMINI_API_KEY = 'AIza-synthetic';
    _resetKeyCacheForTests();
    const { PAGE_DESIGN } = await import('../../../design/page-kit/finish.js');
    const { PAGE_DRAFTS } = await import('../../../design/page-drafts.js');
    const draft = pageDraftOf({ theme: Object.keys(PAGE_DESIGN.looks)[0], first: Object.keys(PAGE_DRAFTS.first)[0], picture: Object.keys(PAGE_DRAFTS.pictures)[0], title: 'Salon' });
    if (!draft) return simWorldFailure('could not construct a valid picked draft', 'draft unavailable');
    const surface = toolSurface('webterm');
    const run = async (about: string) => {
      const line = pickedDraftLine('Plain', draft, about, false);
      const tools = withPageTurn(surface, line, { elanous: { chatWidgets: true } }).specs;
      let answer = '';
      for await (const event of GeminiProvider.streamChat!([{ role: 'user', content: line }], { tools })) if (event.type === 'text') answer += event.delta;
      return { tools, answer };
    };
    const previousOverlay = setUserConfigOverlay(config => ({ ...config, llm: { ...config.llm, provider: 'gemini', model: 'gemini-2.5-flash', fallbackChain: [] }, chat: { ...config.chat, autoCompact: { ...config.chat.autoCompact, enabled: false } }, tools: { ...config.tools, deferred: { ...config.tools.deferred, mode: 'off' } } }));
    try {
      const line = pickedDraftLine('Plain', draft, 'hair salon website', false);
      const push: string[] = [];
      const calls: string[] = [];
      const noop = async () => {};
      const daemon = createDaemonRunTurn(new DaemonSessionHistory(), { tools: 'webterm', toolCwd: ctx.universeRoot, killNonDetachedPty: () => {} });
      await daemon({ sessionId: 'gemini-scene', cwd: ctx.universeRoot, codexArgs: [], userText: line, promptBlocks: [{ type: 'text', text: line }], promptMeta: { elanous: { chatWidgets: true } }, isAborted: () => false, push: async (delta: string) => { push.push(delta); }, pushWithMeta: noop, pushToolCall: async (event: unknown) => { calls.push(JSON.stringify(event)); }, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as unknown as AcpTurnContext);
      if (push.join('') !== salonAnswer) return simWorldFailure(`daemon did not return Gemini page: ${push.join('')}`, 'daemon answer missing');
      const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
      const { createElement } = pwa('react');
      const { renderToStaticMarkup } = pwa('react-dom/server');
      const componentPath = '../../../../apps/pwa/src/components/chat/ChatMessage';
      const { ChatMessageView } = await import(componentPath);
      const answer = push.join('');
      const drawn = renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'gemini-answer', role: 'assistant', text: answer, timestamp: 0, blocks: [{ kind: 'text', text: answer }] } }));
      if ((answer.match(/```html-page\n/g) ?? []).length !== 1 || (drawn.match(/data-elanous-chat-page="card"/g) ?? []).length !== 1 || !drawn.includes('Salon.html')) return simWorldFailure('the chat did not draw exactly one Gemini page', 'page not drawn');
      if (calls.length !== 0 || requests.length !== 1 || 'tools' in requests[0]!) return simWorldFailure('daemon sent tools or started a tool', 'daemon tools wrong');
      refused = true;
      let failure: unknown;
      const bridge = createInProcessAcpBridge();
      const abort = new AbortController();
      const server = runAcpServer({
        shutdownSignal: abort.signal,
        transportFactory: async onConnection => {
          void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'gemini-refusal', close: async () => { try { await bridge.a.writable.close(); } catch {} } });
          return { kind: 'in-process', address: 'test://gemini-refusal', close: async () => { try { await bridge.a.writable.close(); } catch {} } };
        },
        runTurn: async turn => daemon({ ...turn, promptMeta: { elanous: { chatWidgets: true } }, pushToolCall: async event => { calls.push(JSON.stringify(event)); await turn.pushToolCall(event); } }),
      });
      try {
        const client = acp.client({ name: 'sim-gemini' }).onNotification(acp.methods.client.session.update, () => {}).onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } })).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
        await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
        const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: ctx.universeRoot, mcpServers: [] });
        failure = await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: line }] }).then(() => undefined, err => err);
      } finally {
        abort.abort();
        try { await bridge.b.writable.close(); } catch {}
        await server;
        refused = false;
      }
      if (!failure || calls.length !== 0) return simWorldFailure('refused request succeeded or started a tool', 'refusal lost');
      // not-policy: One successful request precedes at least one refused request.
      if (requests.length < 2 || requests.slice(1).some(request => 'tools' in request)) return simWorldFailure('daemon refusal did not reach Gemini without tools', 'refusal request missing');
      const kind = failureKindOf(failure);
      const failed = renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'gemini-failure', role: 'assistant', text: '', timestamp: 0, blocks: [], incomplete: true, meta: { failure: kind } } }));
      if (kind !== 'unknown' || (failed.match(/data-answer-failure="unknown"/g) ?? []).length !== 1 || !failed.includes('The answer could not be made. Send it again.') || failed.includes('data-elanous-chat-page="card"')) return simWorldFailure('the chat did not show one failure notice', 'refusal not shown');
    } finally { setUserConfigOverlay(previousOverlay); }
    requests.length = 0;
    const plain = await run('hair salon website');
    if (plain.tools.length !== 0 || requests.length !== 1 || 'tools' in requests[0]!) return simWorldFailure('empty tool turn did not omit tools in Gemini request', 'empty tools rejected');
    if (plain.answer !== salonAnswer) return simWorldFailure('Gemini response was not returned intact', 'answer missing');
    const booking = await run('restaurant booking page');
    const declarations = requests[1]?.tools?.[0]?.functionDeclarations;
    if (booking.tools.map(t => t.name).join(',') !== 'PagePart' || declarations?.map((t: any) => t.name).join(',') !== 'PagePart') return simWorldFailure('booking did not send exactly PagePart', 'booking tools wrong');
    ctx.recorder.event('gemini.scripted', { emptyToolsOmitted: true, responseReturned: true, bookingTools: ['PagePart'] });
    return { ok: true };
  } finally {
    globalThis.fetch = oldFetch;
    if (oldMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = oldMode;
    if (oldKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = oldKey;
    _resetKeyCacheForTests();
  }
}

async function runPullRequestChecks(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const draft = pageDraftOf({ theme: 'sand', first: Object.keys(PAGE_DRAFTS.first)[0]!, picture: Object.keys(PAGE_DRAFTS.pictures)[0]!, title: 'Sand' });
  if (!draft) return simWorldFailure('missing draft', 'missing draft');
  const base = toolSurface('webterm');
  const dispatched: string[] = [];
  const surface = { ...base, async dispatch(name: string, args: Record<string, unknown>, context: Parameters<typeof base.dispatch>[2]) {
    dispatched.push(name);
    return base.dispatch(name, args, context);
  } };
  const history = new DaemonSessionHistory({ diskDir: join(ctx.universeRoot, 'chat-history') });
  const config = getUserConfig(join(ctx.universeRoot, 'config.json'));
  const configured = { ...config, llm: { ...config.llm, provider: 'gemini' as const, apiKey: 'scene-key', model: 'gemini-2.0-flash' } };
  const oldMode = process.env.ELANOUS_LLM_MODE;
  const previousFetch = globalThis.fetch;
  const wires: Array<Record<string, unknown>> = [];
  let refuse = false;
  process.env.ELANOUS_LLM_MODE = 'real';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('https://generativelanguage.googleapis.com/')) throw new Error('unexpected outside request');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    wires.push(body);
    if (refuse || ('tools' in body && (!Array.isArray(body.tools) || body.tools.length === 0 || (body.tools as Array<{functionDeclarations?: unknown[]}>).some((entry) => entry.functionDeclarations?.length === 0)))) {
      return new Response(JSON.stringify({ error: { code: 400, message: refuse ? 'Provider refused request' : 'tools must be omitted', status: 'INVALID_ARGUMENT' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    const chunk = { candidates: [{ content: { role: 'model', parts: [{ text: cafeAnswer }] }, finishReason: 'STOP' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  const fail = (name: string, actual: unknown) => {
    ctx.recorder.event('check', { name, actual });
    return simWorldFailure(`${name}: ${JSON.stringify(actual)}`, `${name} failed`);
  };
  const request = async (sessionId: string, userText: string) => {
    const response = await handlePromptStreamPost(new Request('http://localhost/v1/prompt/stream', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, userText, chatWidgets: true }),
    }), { noAuth: true, history, toolSurface: surface, toolCwd: ctx.universeRoot });
    const body = await response.text();
    const events = body.split('\n\n').flatMap((frame) => {
      const event = /^event: (.+)$/m.exec(frame)?.[1];
      const data = /^data: (.+)$/m.exec(frame)?.[1];
      return event && data ? [{ event, data: JSON.parse(data) as Record<string, unknown> }] : [];
    });
    return { status: response.status, events, body };
  };
  try {
    return await runWithUserConfigSnapshot(configured, async () => {
      const picked = pickedDraftLine('Calm sand', draft, 'cafe website', false);
      const page = await request(`page-${ctx.seed}`, picked);
      const pageEnd = page.events.find((e) => e.event === 'turn-end')?.data;
      if (page.status !== 200 || wires.length !== 1 || 'tools' in wires[0]! || pageEnd?.text !== cafeAnswer || pageEnd.stopReason !== 'end_turn' || !page.events.some((event) => event.event === 'text-delta' && event.data.full === cafeAnswer)) return fail('C1 Gemini empty tools and answer', { page, wires });
      const blocks = String(pageEnd.text).match(/```html-page\n[\s\S]*?\n```/g) ?? [];
      const messageModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
      const { ChatMessageView } = await import(messageModule);
      const markup = renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'page', role: 'assistant', text: String(pageEnd.text), timestamp: 0, blocks: [{ kind: 'text', text: String(pageEnd.text) }] } }));
      if (blocks.length !== 1 || (markup.match(/data-elanous-chat-page="card"/g) ?? []).length !== 1) return fail('C2 one drawn page', { blocks, markup });
      const booking = await request(`booking-${ctx.seed}`, pickedDraftLine('Calm sand', draft, 'restaurant booking page', false));
      const declarations = (wires[1]?.tools as Array<{ functionDeclarations?: Array<{name: string}> }> | undefined)?.flatMap((entry) => entry.functionDeclarations?.map((tool) => tool.name) ?? []);
      if (booking.status !== 200 || Number(wires.length) !== 2 || JSON.stringify(declarations) !== '["PagePart"]' || booking.events.find((event) => event.event === 'turn-end')?.data.text !== cafeAnswer) return fail('E1 booking tools', { booking, declarations });
      refuse = true;
      const refused = await request(`refused-${ctx.seed}`, picked);
      let failure: unknown;
      try {
        await parsePromptSseStream(new Response(refused.body).body!, {});
      } catch (error) { failure = error; }
      const kind = failureKindOf(failure);
      const text = answerFailureWords(kind, false);
      if (refused.events.filter((event) => event.event === 'error').length !== 1 || kind !== 'unknown' || text !== 'The answer could not be made. Send it again. If it keeps failing, connect another AI in Settings.' || dispatched.includes('app_build') || refused.events.some((event) => event.event === 'turn-end')) return fail('E2 provider refusal and no app', { refused, dispatched, kind, text });
      ctx.recorder.event('check', { name: 'C1 C2 E1 E2', seed: ctx.seed });
      return { ok: true };
    });
  } finally {
    globalThis.fetch = previousFetch;
    if (oldMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = oldMode;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-PICKED-DRAFT-GEMINI',
  title: 'Picked drafts reach the chat through Gemini',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    return withScenarioRunLock(async () => {
      const mainOutcome = await runMainGeminiChecks(ctx);
      if (mainOutcome.ok !== true) return mainOutcome;
      return runPullRequestChecks(ctx);
    });
  },
}];
