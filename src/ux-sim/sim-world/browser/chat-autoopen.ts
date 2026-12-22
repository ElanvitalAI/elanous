import assert from 'node:assert/strict';
import { Command } from 'commander';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { browserWindowRig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import { runFleetBrowserVerb } from '../../../nexus/worker-registry/browser-fleet-remote.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps, validateBrowserSpecs } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { dispatchToolByName, listToolRuntimes } from '../../../tool-runtime/registry.js';
import { renderPwa, type RenderedPage } from '../desktop/overview-render.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const runtime = '../../../../apps/pwa/src/lib/chat-runtime.ts';
const messageView = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const verb = 'desktop_browser_open';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-DEFAULT-TOOL-CHAT-AUTOOPEN',
  title: 'One requested page opens beside chat and leaves one result card without raw calls',
  async run({ universeRoot, seed, recorder }) {
    const runId = 'chat-open-' + seed;
    const url = new URL('https://' + runId + '.invalid/').href;
    const userText = seed % 2 ? 'Browse to ' + url : url + ' 열어줘';
    const { win, electron, views } = browserWindowRig({ home: universeRoot });
    const pane = new BrowserPane(win, electron, () => {}, universeRoot);
    const { runAcpForeignTurnObserver } = await import(runtime);
    const listeners = new Set<(frame: unknown) => void>();
    const emit = (update: object) => {
      for (const receive of listeners) receive({ kind: 'sessionUpdate', params: { sessionId: runId, update } });
    };
    let blocks: unknown[] = [];
    const dispose = runAcpForeignTurnObserver({
      on(kind: string, receive: (frame: unknown) => void) {
        if (kind === 'sessionUpdate') listeners.add(receive);
        return () => listeners.delete(receive);
      },
    }, runId, { onPlaceholder: () => runId, onPartialBlocks: (_: string, next: unknown[]) => { blocks = next; } });
    const props = (streaming: boolean) => ({ minimal: true, message: {
      id: runId, role: 'assistant', timestamp: Date.now(), text: '', streaming, blocks, finalTextStart: 0,
    } });
    let page: RenderedPage | undefined;
    const calls: string[] = [];
    setDesktopBrowserDeps({ home: () => universeRoot, fetchImpl(input, init) {
      calls.push(String(input).split('/').at(-1)!);
      return fetch(input, init);
    } });
    try {
      await pane.startBridge();
      // Initialize the production runtime registry before collecting the chat tool pool.
      await handleMcpRequest({ jsonrpc: '2.0', id: runId, method: 'tools/list' }, {});
      emit({ sessionUpdate: 'elanous_turn_begin' });
      const result = await runCoreTurn({
        sessionId: runId, userText, messages: [{ role: 'user', content: userText }],
        signal: new AbortController().signal,
        tools: listToolRuntimes('tui').filter(rt => rt.id === verb || rt.id === 'web_search').map(rt => rt.spec),
        dispatchTool: (name, args) => dispatchToolByName(name, args, { surface: 'tui' }),
        callbacks: {
          onToolCall: ({ id, name, args }) => emit({ sessionUpdate: 'tool_call', toolCallId: id, title: name, rawInput: args }),
          onToolResult: ({ id, result }) => emit({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', rawOutput: { structured: result } }),
        },
      }, { stream: async (_, handlers, options) => {
        assert.ok(options?.tools?.some(tool => tool.name === verb), 'missing browser tool');
        const args = { url };
        handlers.onToolCall?.({ id: runId, name: verb, args });
        page = await renderPwa(messageView, 'ChatMessageView', () => ({}), props(true), { userAgent: 'Elanous/1 Electron/1' });
        const reply = await handlers.dispatchTool(verb, args, { callId: runId });
        assert.ok(pane.isOpen(), 'Requested page did not open beside chat');
        assert.equal(views.filter(view => view.loads.includes(url)).length, 1);
        const live = page;
        await live.act(() => { live.window.dispatchEvent(new live.window.CustomEvent('elanous:desktop-browser', { detail: { open: pane.isOpen() } })); });
        assert.equal(live.doc.querySelectorAll('[data-elanous-browser-widget="line"]').length, 1);
        assert.equal(live.doc.body.textContent?.match(/Using browser · /g)?.length, 1);
        assert.equal(live.doc.querySelectorAll('[data-elanous-quiet-progress]').length, 0);
        assert.ok(!live.doc.body.innerHTML.includes(verb));
        handlers.onToolResult?.({ id: runId, name: verb, result: reply });
        return 'Opened';
      } });
      assert.equal(result.stopReason, 'end_turn', result.errorMessage);
      emit({ sessionUpdate: 'elanous_turn_end', stopReason: result.stopReason });
      assert.ok(page?.update);
      await page.update(props(false));
      assert.equal(page.doc.querySelectorAll('[data-elanous-browser-widget="card"]').length, 1);
      assert.ok(page.doc.body.textContent?.includes(url), page.doc.body.textContent ?? 'empty');
      assert.doesNotMatch(page.doc.body.innerHTML, /Using browser|desktop_browser_|data-elanous-block-kind="tool_use"/);
      assert.deepEqual(calls, ['open']);
      await page.close();
      page = undefined;

      const cli = async (...extra: string[]) => {
        let reply: Record<string, unknown> = {};
        const command = new Command();
        registerDesktopVerbs(command, line => { reply = JSON.parse(line); }, () => {}, {
          remote: (host, name, data, ms) => runFleetBrowserVerb(host, name, data, ms, { hosts: [], ssh: {} }),
        });
        await command.parseAsync(['open', '--args', JSON.stringify({ url }), '--json', ...(extra.includes('--host') ? [] : ['--local']), ...extra], { from: 'user' });
        return reply;
      };
      const receipt = (door: string, reply: Record<string, unknown>) => {
        const row = { runId, verb: calls.at(-1), ok: reply.ok, url: reply.url };
        recorder.event('browser.verb', { door, ...row });
        return row;
      };
      const local = receipt('cli', await cli());
      assert.deepEqual(local, { runId, verb: 'open', ok: true, url });
      const rpc = await handleMcpRequest({ jsonrpc: '2.0', id: runId, method: 'tools/call',
        params: { name: 'browser', arguments: { tool: verb, args: { url } } } }, {});
      assert.equal(rpc.error, undefined);
      assert.deepEqual(receipt('mcp', (rpc.result as { structuredContent: Record<string, unknown> }).structuredContent), local);
      const denied = await cli('--host', runId);
      assert.equal(denied.code, 'ineligible-host');
      recorder.event('browser.refusal', denied);
      assert.deepEqual(calls, ['open', 'open', 'open']);
      const specs = Object.fromEntries(DESKTOP_BROWSER_RUNTIMES.map(rt => [rt.id, rt.spec]));
      assert.throws(() => validateBrowserSpecs({ ...specs, [verb]: specs.desktop_browser_state! }), /schema mismatch/);
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message.replace(/\s+/g, ' '));
      throw error;
    } finally {
      dispose();
      await page?.close();
      pane.stopBridge();
      setDesktopBrowserDeps(null);
    }
  },
}];
