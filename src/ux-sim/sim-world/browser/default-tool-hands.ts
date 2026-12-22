import assert from 'node:assert/strict';
import { Command } from 'commander';
import { rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import type { LLMToolSpec } from '../../../llm/tool-spec.js';
import { debug } from '../../../debug/log.js';
import { createMcpStdioServer } from '../../../mcp/server.js';
import type { JsonRpcResponse } from '../../../mcp/protocol.js';
import { runFleetBrowserVerb } from '../../../nexus/worker-registry/browser-fleet-remote.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import facts from '../../worlds/browser-fleet-facts.yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'BROWSER-DEFAULT-TOOL-HANDS-LIVE';
const tool = 'desktop_browser_open';
// Inject serialized client events at the production stdio entry, without vendor credentials.
function client() {
  let receive: (line: string) => void = () => {};
  let seq = 0;
  const pending = new Map<number, (reply: JsonRpcResponse) => void>();
  const server = createMcpStdioServer({
    onLine(cb) { receive = cb; return () => { receive = () => {}; }; },
    write(line) {
      const reply = JSON.parse(line) as JsonRpcResponse;
      pending.get(Number(reply.id))?.(reply);
      pending.delete(Number(reply.id));
    },
  });
  return { stop: server.stop, rpc(method: string, params = {}) {
    return new Promise<JsonRpcResponse>(resolve => {
      const request = ++seq;
      pending.set(request, resolve);
      receive(JSON.stringify({ jsonrpc: '2.0', id: request, method, params }));
    });
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Three synthetic hands discover the default bundle and leave correlated browser receipts',
  async run({ universeRoot, recorder, seed }) {
    const { pane, views } = rig({ home: universeRoot });
    const telemetry: unknown[] = [];
    const unsubscribe = debug.registerSink({ name: id, emit(row) {
      if (row.category === 'mcp.browser' && row.event === 'hand-receipt') telemetry.push(row.data);
    } });
    setDesktopBrowserDeps({ home: () => universeRoot });
    try {
      await pane.startBridge();
      const child = buildCliAgentTools(undefined, undefined, universeRoot);
      assert.equal(child.specs.filter(t => t.name === 'browser').length, 1, 'Planless child needs the default browser');
      assert.ok(!child.specs.some(t => t.name === 'Plan' || t.name === 'MarkStepDone'));
      for (const hand of facts.hand_clients) {
        const wire = client();
        const runId = `hands-${seed}-${hand}`;
        const actorId = `hand-${hand}`;
        const url = new URL('/' + runId, facts.document_origin).href;
        const args = { runId, actorId, url };
        try {
          const childResult = await child.dispatch('browser', { tool, args }) as { ok: boolean };
          assert.equal(childResult.ok, true);
          const initialized = await wire.rpc('initialize', { clientInfo: { name: hand, version: 'synthetic' } });
          assert.equal(initialized.error, undefined);
          const listed = await wire.rpc('tools/list');
          const tools = (listed.result as { tools: { name: string; description: string; inputSchema: LLMToolSpec['parameters'] }[] }).tools;
          assert.equal(tools.filter(t => t.name === 'browser').length, 1);
          assert.ok(!tools.some(t => t.name === tool));
          const invoke = async (arguments_: object) => {
            const reply = await wire.rpc('tools/call', { name: 'browser', arguments: arguments_ });
            assert.equal(reply.error, undefined);
            return (reply.result as { structuredContent: Record<string, unknown> }).structuredContent;
          };
          const catalog = await invoke({});
          assert.ok((catalog.tools as { name: string }[]).some(t => t.name === tool));
          const userText = 'Open ' + url;
          const turn = await runCoreTurn({
            sessionId: runId, userText, messages: [{ role: 'user', content: userText }],
            signal: new AbortController().signal, callbacks: {},
            tools: tools.map(t => ({ name: t.name, description: t.description, parameters: t.inputSchema })),
            dispatchTool: async (name, data) => { assert.equal(name, 'browser'); return invoke(data); },
          }, { stream: async (_, handlers, options) => {
            assert.ok(options?.tools?.some(t => t.name === 'browser'));
            const result = await handlers.dispatchTool('browser', { tool, args }, { callId: runId });
            assert.equal((result as { ok: boolean }).ok, true);
            return 'Opened';
          } });
          assert.equal(turn.stopReason, 'end_turn');
          let cliReply: Record<string, unknown> = {};
          const cli = new Command();
          registerDesktopVerbs(cli, line => { cliReply = JSON.parse(line); }, () => {}, {});
          await cli.parseAsync(['open', '--local', '--json', '--args', JSON.stringify(args)], { from: 'user' });
          assert.equal(cliReply.ok, true);
          assert.ok(views.some(view => view.loads.includes(url)));
          const steps = pane['world'].bridge.ledger.list({ run: runId });
          assert.equal(steps.length, 3, 'Planless child, CLI and MCP must persist receipts on the same run');
          assert.ok(steps.every(step => step.action === 'open' && step.actorId === actorId && step.status === 'ok'));
          assert.deepEqual(telemetry.at(-1), { run: runId, actorId, client: hand, tool, ok: true });
          recorder.event('browser.hand.sim-receipt', { runId, hand, tool, steps: steps.length, live: false });
        } finally { wire.stop(); }
      }
      assert.equal(telemetry.length, facts.hand_clients.length * 2);
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message.replace(/\s+/g, ' '));
      throw error;
    } finally { unsubscribe(); pane.stopBridge(); setDesktopBrowserDeps(null); }
  },
}, {
  id: id + '-UNKNOWN-HOST', title: 'An unregistered remote host is refused before transport',
  async run({ seed, recorder }) {
    let calls = 0, reply: Record<string, unknown> = {};
    const cli = new Command();
    registerDesktopVerbs(cli, line => { reply = JSON.parse(line); }, () => {}, {
      remote: (host, verb, args, ms) => runFleetBrowserVerb(host, verb, args, ms, {
        hosts: [], ssh: { spawnImpl: () => { calls++; throw Error('Unexpected transport'); } },
      }),
    });
    await cli.parseAsync(['state', '--host', 'unregistered-' + seed, '--json'], { from: 'user' });
    assert.equal(reply.code, 'ineligible-host');
    assert.equal(reply.ok, false);
    assert.equal(calls, 0);
    recorder.event('browser.hand.refusal', { code: reply.code, calls });
    return { ok: true };
  },
}, {
  id: id + '-SCHEMA-DRIFT', title: 'Catalog drift refuses CLI startup before a browser action',
  async run({ recorder }) {
    const runtime = DESKTOP_BROWSER_RUNTIMES.find(rt => rt.id === tool)!;
    const name = runtime.spec.name;
    try {
      runtime.spec.name = 'synthetic-schema-drift';
      assert.throws(() => registerDesktopVerbs(new Command(), () => {}, () => {}, {}), /Invalid browser verb schema/);
      recorder.event('browser.hand.refusal', { code: 'schema-drift' });
      return { ok: true };
    } finally { runtime.spec.name = name; }
  },
}];
