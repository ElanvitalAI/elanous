// A picked draft's actual Gemini provider request, with only the network faked.
import { createRequire } from 'node:module';
import { _resetKeyCacheForTests } from '../../../config.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { pageDraftOf, pickedDraftLine } from '../../../design/page-drafts.js';
import { withPageTurn } from '../../../design/picked-draft-turn.js';
import { GeminiProvider } from '../../../llm.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { setUserConfigOverlay } from '../../../user-config/reader.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import * as acp from '@agentclientprotocol/sdk';
import { runAcpServer } from '../../../acp/server.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import { failureKindOf } from '../../../acp/turn-failure-words.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-PICKED-DRAFT-GEMINI',
  title: 'A picked draft reaches Gemini and draws a page',
  async run(ctx) {
    const oldFetch = globalThis.fetch;
    const oldKey = process.env.GEMINI_API_KEY;
    const oldMode = process.env.ELANOUS_LLM_MODE;
    const requests: Array<Record<string, any>> = [];
    let refused = false;
    const page = 'Here is your page.\n\n```html-page\n<!doctype html><html><head><title>Salon</title></head><body><h1>Salon</h1></body></html>\n```';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = init?.body ?? (input instanceof Request ? await input.text() : '');
      const body = JSON.parse(String(raw)) as Record<string, any>;
      requests.push(body);
      if (refused) return new Response(JSON.stringify({ error: { message: 'provider refused request' } }), { status: 400 });
      if (body.tools?.some((tool: any) => Array.isArray(tool.functionDeclarations) && tool.functionDeclarations.length === 0) || (Array.isArray(body.tools) && body.tools.length === 0)) {
        return new Response(JSON.stringify({ error: { message: 'empty tools rejected' } }), { status: 400 });
      }
      return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: page }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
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
        if (push.join('') !== page) return simWorldFailure(`daemon did not return Gemini page: ${push.join('')}`, 'daemon answer missing');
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
      if (plain.answer !== page) return simWorldFailure('Gemini response was not returned intact', 'answer missing');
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
  },
}];
