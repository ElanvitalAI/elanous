import { bridgeCoreTurnToAcp } from '../../../acp/core-turn-bridge.js';
import * as acp from '@agentclientprotocol/sdk';
import { readInputSourceMeta } from '../../../acp/input-source-meta.js';
import { runAcpServer } from '../../../acp/server.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import { atelierServerId } from '../../../kit/studio-mcp/paid-policy.js';
import { createMcpProxyRuntime } from '../../../mcp/proxy-runtime.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import { withFakeModelScene } from '../../fake-llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-ATELIER-PAID-ASKS',
  title: 'Atelier paid commands ask in chat',
  async run(ctx) {
    const counts: Record<string, number> = {};
    const cards: string[] = [];
    const alwaysOffered: string[] = [];
    let choice = 'deny-once';
    let scheduledHasNoPaidApprover = false;
    const names = ['open.in_atelier', 'gen3d', 'future.command'];
    const authorizer = { isGranted: (_server: string, tool: string) => tool !== 'future.command' };
    const runtimes = new Map(names.map(name => [name, createMcpProxyRuntime({
      serverId: atelierServerId,
      mcpTool: { name, description: 'Fake command', inputSchema: { type: 'object', properties: {} } },
      client: { async callTool(tool) { counts[tool] = (counts[tool] ?? 0) + 1; return { content: [{ type: 'text', text: 'done' }] }; } },
      authorizer, askTools: names,
    })]));
    const wire = (name: string) => `${atelierServerId}__${name.replaceAll('.', '__')}`;
    const specs = names.map(name => ({ name: wire(name), description: 'Fake command', parameters: { type: 'object' as const, properties: {} } }));
    const run = bridgeCoreTurnToAcp({
      getMessages: () => [{ role: 'user', content: 'Run this Atelier command.' }],
      getTools: () => specs,
      dispatchTool: async (called, args) => {
        const found = names.find(item => wire(item) === called || `${atelierServerId}.${item}` === called);
        if (!found) return { error: `Unknown tool: ${called}` };
        return runtimes.get(found)!.run(args, { surface: 'tui' } as never);
      },
    });
    const open = async (toolApproval: 'ask' | 'off') => {
    const bridge = createInProcessAcpBridge();
    const fake = { ordinaryTool: '', requests: [], steps: [] } as Parameters<typeof withFakeModelScene>[0];
    const server = withFakeModelScene(fake, () => runAcpServer({ stdioInput: bridge.a.readable, stdioOutput: bridge.a.writable, runTurn: turn => {
      if (readInputSourceMeta(turn.promptMeta)?.kind === 'scheduled') scheduledHasNoPaidApprover = turn.approvePaidTool === undefined && typeof turn.approveTool === 'function';
      return run(turn);
    }, toolApproval }));
    const client = acp.client({ name: 'scene' })
      .onNotification(acp.methods.client.session.update, () => {})
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
        cards.push(params.toolCall.title ?? '');
        if (params.options.some(option => option.kind === 'allow_always')) alwaysOffered.push(params.toolCall.title ?? '');
        const kind = choice === 'deny-once' ? 'reject-once' : choice;
        const optionId = params.options.find(option => option.optionId.endsWith(kind))?.optionId;
        if (!optionId) throw new Error(`Missing approval option: ${kind}`);
        return { outcome: { outcome: 'selected', optionId } } as never;
      })
      .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: ctx.universeRoot, mcpServers: [] });
    const request = async (name: string, decision: 'allow-once' | 'deny-once', scheduled = false) => {
      const tool = wire(name);
      choice = decision;
      fake.ordinaryTool = tool;
      fake.steps = [
        { type: 'tool_call', id: `call-${name}`, name: tool, args: {} },
        { type: 'text', delta: 'Done.' },
      ];
      await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'Run this Atelier command.' }], ...(scheduled ? { _meta: { input_source: { kind: 'scheduled' } } } : {}) });
    };
    const close = async () => { client.close(); await bridge.b.writable.close(); await server; };
    return { request, close };
    };
    const { request, close } = await open('ask');
    await request('open.in_atelier', 'deny-once');
    const free = counts['open.in_atelier'] === 1 && cards.length === 0;
    await request('gen3d', 'deny-once');
    const refused = !counts.gen3d && cards[0] === 'Generate a 3D model · Costs up to $0.60';
    await request('gen3d', 'allow-once');
    const allowed = counts.gen3d === 1 && cards[1] === 'Generate a 3D model · Costs up to $0.60';
    await request('gen3d', 'deny-once');
    const asksAgain = counts.gen3d === 1 && cards[2] === 'Generate a 3D model · Costs up to $0.60';
    await request('future.command', 'deny-once');
    await close();
    const unknown = !counts['future.command'] && cards[3] === 'future.command · Price not known before running';
    const direct = await runtimes.get('gen3d')!.run({}, { surface: 'tui' } as never);
    const autopilot = await runtimes.get('gen3d')!.run({}, { surface: 'workflow' } as never);
    const external = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: wire('gen3d'), arguments: {} } });
    const doors = counts.gen3d === 1 && direct.ok === false && autopilot.ok === false && !!external.error;
    // The terminal chat turns the general approvals off. Money still asks there, once per call.
    const terminal = await open('off');
    await terminal.request('open.in_atelier', 'deny-once');
    const terminalFree = counts['open.in_atelier'] === 2 && cards.length === 4;
    await terminal.request('gen3d', 'deny-once');
    const terminalRefused = counts.gen3d === 1 && cards.length === 5;
    await terminal.request('gen3d', 'allow-once');
    const terminalAllowed = counts.gen3d === 2 && cards.length === 6;
    const beforeScheduled = cards.length;
    await terminal.request('gen3d', 'allow-once', true);
    const scheduledRefused = cards.length === beforeScheduled && counts.gen3d === 2;
    await terminal.close();
    const checks = { scheduledHasNoPaidApprover, scheduledRefused, noAlwaysForMoney: alwaysOffered.length === 0, terminalFree, terminalRefused, terminalAllowed, free, refused, allowed, asksAgain, unknown, doors };
    ctx.recorder.event('atelier-paid-asks', { checks, counts, cards });
    if (Object.keys(counts).length === 0 && cards.length === 0) return { ok: false, diff: 'Nothing to measure: the fake chat produced no command calls or approval cards.' };
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: `Failed checks: ${JSON.stringify(checks)}; counts=${JSON.stringify(counts)}; cards=${JSON.stringify(cards)}` };
  },
}];
