// TRIGGER-MCP (GRAPH-SCHEDULER §1-1 ⑤, §1-3, §3) — bidirectional MCP triggers:
//   ① Inbound MCP: `graph.event` / `graph.run` on the MCP server, gated by PAT gateway auth.
//   ② Subscribed MCP: external MCP server notifications & resource updates → `mcp.notify:<server>/<method>`.
// Both directions share the exact same dispatch entrance (`dispatchDeclaredGraphExternalEvent` → `dispatchGraphTriggerRun`),
// risk classes (`read | write | external-send`), first-firing person confirmation, and registry ledger rows.

import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  dispatchMcpGraphTrigger,
  MCP_INBOUND_EVENT_TYPE,
  mcpGraphEventEnvelope,
  mcpNotifyEventType,
} from '../graph-runner/graph-events.js';
import { listGraphRuns } from '../graph-runner/runner.js';
import { getGraphTriggerDispatchBinding } from '../loops/graph-trigger-dispatch-lease.js';
import { startMcpGateway } from '../mcp-gateway/gateway.js';
import { issueMcpPat, revokeMcpPat } from '../mcp-gateway/pat-store.js';
import { handleMcpHttpPost } from '../nexus/api/mcp-http.js';
import { ensureAdminToken, mintScopedToken } from '../auth/token-store.js';
import { McpClient, type ChildProcessLike, type McpHttpFetch } from './client.js';
import { handleMcpRequest, type McpServerContext } from './server.js';
import {
  attachMcpNotificationTrigger,
  listMcpTriggerLedgerRows,
  type AskMcpGraphFirstFiring,
  type McpInboundTriggerRoute,
  type McpSubscribedTriggerRoute,
} from './mcp-trigger.js';

const dirs: string[] = [];
const servers: Array<ReturnType<typeof Bun.serve>> = [];
const clients: McpClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.dispose();
  for (const server of servers.splice(0)) server.stop(true);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = 1_700_100_000_000;

function graphFixture(id: string, events: readonly string[]): { file: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), `mcp-trigger-${id}-`));
  dirs.push(root);
  const file = join(root, `${id}.yaml`);
  const triggerBlock = events.length
    ? `loop:\n  trigger:\n    events: [${events.map((e) => JSON.stringify(e)).join(', ')}]\n`
    : '';
  // 출처: #33859 · #24814 graph.yaml fixture 스키마 관례(version 1 · max_visits 1)
  const yamlText = [
    'graph_id: ' + id,
    'version: 1',
    'entry_node: done',
    'terminal_nodes: [done]',
    'nodes:',
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    'edges: []',
    triggerBlock,
  ].join('\n');
  writeFileSync(file, yamlText);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  return { file, root };
}

class FakeMcpChild extends EventEmitter implements ChildProcessLike {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly received: Array<Record<string, unknown>> = [];
  readonly stdin = {
    write: (chunk: string) => {
      for (const raw of chunk.split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> };
        this.received.push(msg);
        if (typeof msg.id === 'number') {
          if (msg.method === 'initialize') {
            this.pushLine({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2025-11-25', capabilities: { resources: { subscribe: true } }, serverInfo: { name: 'fake-ext', version: '1.0' } },
            });
          } else {
            this.pushLine({ jsonrpc: '2.0', id: msg.id, result: {} });
          }
        }
      }
      return true;
    },
  };
  pushLine(obj: Record<string, unknown>): void {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(obj)}\n`, 'utf8'));
  }
  kill(): boolean {
    queueMicrotask(() => this.emit('exit', 0, null));
    return true;
  }
}

describe('TRIGGER-MCP — envelope & shared dispatch entrance', () => {
  test('mcpNotifyEventType and mcpGraphEventEnvelope build canonical mcp.notify:<server>/<method> and dedupeKey mcp:<server>:<id>', () => {
    const type = mcpNotifyEventType('market-feed', 'notifications/resources/updated');
    expect(type).toBe('mcp.notify:market-feed/notifications/resources/updated');
    const at = new Date(NOW).toISOString();
    const env = mcpGraphEventEnvelope({
      direction: 'subscribed',
      server: 'market-feed',
      id: 'evt-01',
      eventType: type,
      at,
      payload: { uri: 'mcp://market/alerts' },
      graphPath: '/graphs/alerts.yaml',
      danger: 'read',
    });
    expect(env).toEqual({
      eventId: 'mcp:market-feed:evt-01',
      type: 'mcp.notify:market-feed/notifications/resources/updated',
      dedupeKey: 'mcp:market-feed:evt-01',
      at,
      payload: { uri: 'mcp://market/alerts' },
    });
  });

  test('dispatchMcpGraphTrigger uses the single dispatch entrance (idempotent replay, ignored undeclared)', async () => {
    const { file, root } = graphFixture('mcp-direct', [MCP_INBOUND_EVENT_TYPE]);
    const env = {
      direction: 'inbound' as const,
      server: 'ci-hook',
      id: 'call-001',
      eventType: MCP_INBOUND_EVENT_TYPE,
      at: new Date(NOW).toISOString(),
      payload: { run: 7 },
      graphPath: file,
      danger: 'read' as const,
    };
    const first = await dispatchMcpGraphTrigger(env, { registryRoot: root, stateRoot: root });
    expect(first.disposition).toBe('started');
    const second = await dispatchMcpGraphTrigger(env, { registryRoot: root, stateRoot: root });
    expect(second.disposition).toBe('duplicate');
    if (first.disposition !== 'ignored' && second.disposition !== 'ignored') {
      expect(second.runId).toBe(first.runId);
    }
    expect(listGraphRuns(root).runs.filter((r) => r.graphId === 'mcp-direct')).toHaveLength(1);
    const binding = getGraphTriggerDispatchBinding(
      { triggerId: `event:mcp-direct:${MCP_INBOUND_EVENT_TYPE}`, dedupeKey: 'mcp:ci-hook:call-001', graphId: 'mcp-direct' },
      { registryRoot: root },
    );
    expect(binding?.graphId).toBe('mcp-direct');

    const quiet = graphFixture('mcp-quiet', []);
    const ignored = await dispatchMcpGraphTrigger(
      { ...env, graphPath: quiet.file, id: 'call-002' },
      { registryRoot: quiet.root, stateRoot: quiet.root },
    );
    expect(ignored).toEqual({
      disposition: 'ignored',
      reason: 'event-not-declared',
      graphId: 'mcp-quiet',
      eventId: 'mcp:ci-hook:call-002',
    });
  });
});

describe('TRIGGER-MCP ① — inbound MCP graph.event / graph.run + PAT gateway auth', () => {
  test('unauthenticated callers cannot list or call graph.event/graph.run (fail closed + denied ledger row)', async () => {
    const { file, root } = graphFixture('inbound-unauth', [MCP_INBOUND_EVENT_TYPE]);
    const noCtx = await handleMcpRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'graph.event', arguments: { target: 'ci', id: 'c1' } },
    });
    expect(noCtx.error?.code).toBe(-32001);

    const routes: McpInboundTriggerRoute[] = [{ name: 'ci', graphPath: file, danger: 'read' }];
    const unauthCtx: McpServerContext = {
      mcpTrigger: { routes, stateRoot: root, now: () => NOW },
    };
    const listed = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, unauthCtx);
    const names = ((listed.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
    expect(names).not.toContain('graph.event');
    expect(names).not.toContain('graph.run');

    const denied = await handleMcpRequest(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'graph.run', arguments: { target: 'ci', id: 'c1' } } },
      unauthCtx,
    );
    expect(denied.error?.code).toBe(-32001);
    expect(listGraphRuns(root).runs).toHaveLength(0);
    const ledger = listMcpTriggerLedgerRows(root);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      direction: 'inbound',
      principal: 'unauthenticated',
      disposition: 'denied',
      reason: 'pat-unauthenticated',
      runId: null,
    });
  });

  test('PAT gateway → nexus /v1/mcp → handleMcpRequest authenticates graph.event/graph.run and records registry ledger rows', async () => {
    const { file, root } = graphFixture('inbound-pat', [MCP_INBOUND_EVENT_TYPE]);
    const patRoot = mkdtempSync(join(tmpdir(), 'mcp-pat-root-'));
    const tokenDir = mkdtempSync(join(tmpdir(), 'mcp-token-dir-'));
    dirs.push(patRoot, tokenDir);
    const pat = issueMcpPat('ci-bot', {}, patRoot);
    ensureAdminToken({ configDir: tokenDir });
    const nexusToken = mintScopedToken({ scope: 'mcp-public' }, { configDir: tokenDir });
    const routes: McpInboundTriggerRoute[] = [{ name: 'ci', graphPath: file, danger: 'read' }];

    const nexus = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        return handleMcpHttpPost(req, {
          peerAddress: '127.0.0.1',
          tokenStorePaths: { configDir: tokenDir },
          mcpTrigger: { routes, stateRoot: root, now: () => NOW },
        });
      },
    });
    const gateway = startMcpGateway({
      host: '127.0.0.1',
      port: 0,
      nexusUrl: `http://127.0.0.1:${nexus.port}`,
      nexusToken,
      patRoot,
      publicUrl: 'https://mcp.elanous.test',
    });
    servers.push(gateway, nexus);

    const post = (token: string | undefined, rpc: Record<string, unknown>) =>
      fetch(`http://127.0.0.1:${gateway.port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(rpc),
      });

    // Missing or invalid PAT is blocked at the gateway (401).
    expect((await post(undefined, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);
    expect((await post('bogus-token', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401);

    // Valid PAT sees graph.event and graph.run in tools/list.
    const listRes = await post(pat.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    const names = listed.result.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['graph.event', 'graph.run']));

    // First call starts one graph run; replay with same id deduplicates to the same run.
    const call1 = await post(pat.token, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'graph.event', arguments: { target: 'ci', id: 'build-99', payload: { sha: 'abc123' } } },
    });
    expect(call1.status).toBe(200);
    const body1 = (await call1.json()) as { result: { structuredContent: { ok: boolean; disposition: string; graphId: string; runId: string; dedupeKey: string } } };
    expect(body1.result.structuredContent).toMatchObject({
      ok: true,
      disposition: 'started',
      graphId: 'inbound-pat',
      dedupeKey: 'mcp:ci:build-99',
    });

    const call2 = await post(pat.token, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'graph.run', arguments: { target: 'ci', id: 'build-99', payload: { sha: 'abc123' } } },
    });
    const body2 = (await call2.json()) as { result: { structuredContent: { ok: boolean; disposition: string; runId: string } } };
    expect(body2.result.structuredContent).toMatchObject({
      ok: true,
      disposition: 'duplicate',
      runId: body1.result.structuredContent.runId,
    });
    expect(listGraphRuns(root).runs.filter((r) => r.graphId === 'inbound-pat')).toHaveLength(1);

    // Revoking the PAT immediately cuts access.
    revokeMcpPat('ci-bot', patRoot);
    expect((await post(pat.token, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'graph.event', arguments: { target: 'ci', id: 'build-100' } },
    })).status).toBe(401);

    const ledger = listMcpTriggerLedgerRows(root);
    expect(ledger.map((r) => ({ direction: r.direction, principal: r.principal, dedupeKey: r.dedupeKey, disposition: r.disposition }))).toEqual([
      { direction: 'inbound', principal: 'pat:ci-bot', dedupeKey: 'mcp:ci:build-99', disposition: 'started' },
      { direction: 'inbound', principal: 'pat:ci-bot', dedupeKey: 'mcp:ci:build-99', disposition: 'duplicate' },
    ]);
  });

  test('write/external-send inbound trigger holds first firing for a person, remembers exact pairing, and re-asks on repoint or escalation', async () => {
    const a = graphFixture('write-a', [MCP_INBOUND_EVENT_TYPE]);
    const b = graphFixture('write-b', [MCP_INBOUND_EVENT_TYPE]);
    const asks: Array<{ triggerKey: string; graphPath: string; danger: string }> = [];
    const answers: Array<'approve' | 'deny' | 'timeout'> = [];
    const ask: AskMcpGraphFirstFiring = async (req) => {
      asks.push({ triggerKey: req.triggerKey, graphPath: req.graphPath, danger: req.danger });
      return answers.shift() ?? 'timeout';
    };

    const call = async (id: string, route: McpInboundTriggerRoute, withAsk = true) =>
      handleMcpRequest(
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'graph.event', arguments: { target: route.name, id } } },
        {
          mcpTrigger: {
            patName: 'ops-pat',
            routes: [route],
            stateRoot: a.root,
            now: () => NOW,
            ...(withAsk ? { askGraphFirstFiring: ask } : {}),
          },
        },
      );

    // Absent person channel = fail closed (held).
    const noChannel = await call('w0', { name: 'deploy', graphPath: a.file, danger: 'write' }, false);
    expect((noChannel.result as { isError?: boolean; structuredContent: Record<string, unknown> })).toMatchObject({
      isError: true,
      structuredContent: { ok: false, disposition: 'held', code: 'graph-first-firing', reason: 'graph-first-firing-person-timeout' },
    });

    // Person denies first firing → held, 0 runs.
    answers.push('deny');
    const denied = await call('w1', { name: 'deploy', graphPath: a.file, danger: 'write' });
    expect((denied.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      ok: false,
      disposition: 'held',
      code: 'graph-first-firing',
      reason: 'graph-first-firing-person-denied',
    });
    expect(listGraphRuns(a.root).runs).toHaveLength(0);

    // Person approves → starts, persists (inbound:deploy · a.file · write).
    answers.push('approve');
    const approved = await call('w2', { name: 'deploy', graphPath: a.file, danger: 'write' });
    expect((approved.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      ok: true,
      disposition: 'started',
      graphId: 'write-a',
    });
    const stored = JSON.parse(readFileSync(join(a.root, 'mcp-trigger-first-firing.json'), 'utf8')) as Record<string, unknown>;
    expect(stored).toMatchObject({ 'inbound:deploy': { graphPath: a.file, danger: 'write' } });

    // Second firing of same pairing fires without asking again.
    const again = await call('w3', { name: 'deploy', graphPath: a.file, danger: 'write' });
    expect((again.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      ok: true,
      disposition: 'started',
    });
    expect(asks).toHaveLength(2);

    // Repointing graphPath invalidates stored approval and asks again.
    answers.push('deny');
    const repointed = await call('w4', { name: 'deploy', graphPath: b.file, danger: 'write' });
    expect((repointed.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      ok: false,
      disposition: 'held',
      code: 'graph-first-firing',
    });
    expect(asks).toHaveLength(3);
    expect(asks[2]).toMatchObject({ triggerKey: 'inbound:deploy', graphPath: b.file, danger: 'write' });

    // Escalating danger to external-send asks again even on original graphPath.
    answers.push('deny');
    const escalated = await call('w5', { name: 'deploy', graphPath: a.file, danger: 'external-send' });
    expect((escalated.result as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({
      ok: false,
      disposition: 'held',
      code: 'graph-first-firing',
    });
    expect(asks).toHaveLength(4);
    expect(asks[3]).toMatchObject({ triggerKey: 'inbound:deploy', graphPath: a.file, danger: 'external-send' });
  });
});

describe('TRIGGER-MCP ② — subscribed MCP notifications & resource updates → mcp.notify:<server>/<method>', () => {
  test('McpClient keeps notification-dropped when no subscriber is attached', async () => {
    const fake = new FakeMcpChild();
    const logs: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const client = new McpClient({
      id: 'ext-unsubscribed',
      command: ['fake'],
      spawn: () => fake,
      logger: (event, fields) => logs.push({ event, fields: fields ?? {} }),
      reconnectBackoffMs: [],
      now: () => NOW,
    });
    clients.push(client);
    await client.start();
    fake.pushLine({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'mcp://x/y' } });
    expect(logs.some((l) => l.event === 'mcp.client.notification-dropped' && l.fields.method === 'notifications/resources/updated')).toBe(true);
  });

  test('subscribed McpClient forwards notifications/resources/updated and custom notifications through shared gate + ledger', async () => {
    const resEvent = mcpNotifyEventType('market', 'notifications/resources/updated');
    const alertEvent = mcpNotifyEventType('market', 'notifications/alert');
    const readGraph = graphFixture('sub-read', [resEvent]);
    const writeGraph = graphFixture('sub-write', [alertEvent]);
    const fake = new FakeMcpChild();
    const logs: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const client = new McpClient({
      id: 'market',
      command: ['fake'],
      spawn: () => fake,
      logger: (event, fields) => logs.push({ event, fields: fields ?? {} }),
      reconnectBackoffMs: [],
      now: () => NOW,
    });
    clients.push(client);
    await client.start();

    const asks: Array<{ triggerKey: string; danger: string }> = [];
    const answers: Array<'approve' | 'deny'> = ['deny', 'approve'];
    const routes: McpSubscribedTriggerRoute[] = [
      {
        server: 'market',
        method: 'notifications/resources/updated',
        resourceUri: 'mcp://market/ticks',
        graphPath: readGraph.file,
        danger: 'read',
      },
      {
        server: 'market',
        method: 'notifications/alert',
        graphPath: writeGraph.file,
        danger: 'external-send',
      },
    ];
    const binding = attachMcpNotificationTrigger(client, {
      routes,
      stateRoot: readGraph.root,
      now: () => NOW,
      askGraphFirstFiring: async (req) => {
        asks.push({ triggerKey: req.triggerKey, danger: req.danger });
        return answers.shift() ?? 'approve';
      },
    });

    const subscribed = await binding.subscribeDeclaredResources();
    expect(subscribed).toEqual(['mcp://market/ticks']);
    expect(fake.received.some((m) => m.method === 'resources/subscribe' && (m.params as { uri?: string })?.uri === 'mcp://market/ticks')).toBe(true);

    // Resource update fires read-danger graph once; identical version replay deduplicates.
    fake.pushLine({
      jsonrpc: '2.0',
      method: 'notifications/resources/updated',
      params: { uri: 'mcp://market/ticks', version: 'v42' },
    });
    await binding.flush();
    fake.pushLine({
      jsonrpc: '2.0',
      method: 'notifications/resources/updated',
      params: { uri: 'mcp://market/ticks', version: 'v42' },
    });
    await binding.flush();
    expect(listGraphRuns(readGraph.root).runs.filter((r) => r.graphId === 'sub-read')).toHaveLength(1);
    expect(logs.some((l) => l.event === 'mcp.client.notification-dropped')).toBe(false);
    expect(logs.filter((l) => l.event === 'mcp.client.notification-received')).toHaveLength(2);

    // external-send notification: first firing denied → held; second approved → started; third skips ask.
    fake.pushLine({ jsonrpc: '2.0', method: 'notifications/alert', params: { eventId: 'a-1', level: 'high' } });
    await binding.flush();
    expect(listGraphRuns(readGraph.root).runs.filter((r) => r.graphId === 'sub-write')).toHaveLength(0);

    fake.pushLine({ jsonrpc: '2.0', method: 'notifications/alert', params: { eventId: 'a-2', level: 'high' } });
    await binding.flush();
    expect(listGraphRuns(readGraph.root).runs.filter((r) => r.graphId === 'sub-write')).toHaveLength(1);

    fake.pushLine({ jsonrpc: '2.0', method: 'notifications/alert', params: { eventId: 'a-3', level: 'high' } });
    await binding.flush();
    expect(listGraphRuns(readGraph.root).runs.filter((r) => r.graphId === 'sub-write')).toHaveLength(2);
    expect(asks).toHaveLength(2);

    const ledger = listMcpTriggerLedgerRows(readGraph.root);
    expect(ledger.map((r) => ({ direction: r.direction, eventType: r.eventType, disposition: r.disposition, danger: r.danger }))).toEqual([
      { direction: 'subscribed', eventType: resEvent, disposition: 'started', danger: 'read' },
      { direction: 'subscribed', eventType: resEvent, disposition: 'duplicate', danger: 'read' },
      { direction: 'subscribed', eventType: alertEvent, disposition: 'held', danger: 'external-send' },
      { direction: 'subscribed', eventType: alertEvent, disposition: 'started', danger: 'external-send' },
      { direction: 'subscribed', eventType: alertEvent, disposition: 'started', danger: 'external-send' },
    ]);

    binding.detach();
  });

  test('Streamable HTTP SSE interleaved server notification triggers mcp.notify:<server>/<method>', async () => {
    const resEvent = mcpNotifyEventType('remote-sse', 'notifications/resources/updated');
    const readGraph = graphFixture('sub-sse', [resEvent]);
    let requestCount = 0;
    const fakeFetch: McpHttpFetch = async (_url, init) => {
      const rpc = JSON.parse(init.body) as { id?: number; method: string };
      requestCount += 1;
      if (rpc.method === 'initialize') {
        return {
          status: 200,
          headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : null) },
          text: async () => JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-11-25', capabilities: {} } }),
        };
      }
      if (rpc.method === 'notifications/initialized') {
        return { status: 202, headers: { get: () => null }, text: async () => '' };
      }
      // Interleave a server notification ahead of the matching JSON-RPC response in the SSE body.
      const sseBody = [
        `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'mcp://remote/feed', eventId: 'sse-evt-1' } })}\n\n`,
        `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [] } })}\n\n`,
      ].join('');
      return {
        status: 200,
        headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
        text: async () => sseBody,
      };
    };

    const client = new McpClient({
      id: 'remote-sse',
      url: 'https://remote-mcp.test/mcp',
      fetch: fakeFetch,
      reconnectBackoffMs: [],
      now: () => NOW,
    });
    clients.push(client);
    const binding = attachMcpNotificationTrigger(client, {
      routes: [
        {
          server: 'remote-sse',
          method: 'notifications/resources/updated',
          resourceUri: 'mcp://remote/feed',
          graphPath: readGraph.file,
          danger: 'read',
        },
      ],
      stateRoot: readGraph.root,
      now: () => NOW,
    });

    await client.start();
    await client.listTools();
    await binding.flush();
    expect(requestCount).toBeGreaterThanOrEqual(3);
    expect(listGraphRuns(readGraph.root).runs.filter((r) => r.graphId === 'sub-sse')).toHaveLength(1);
    const ledger = listMcpTriggerLedgerRows(readGraph.root);
    expect(ledger).toEqual([
      expect.objectContaining({
        direction: 'subscribed',
        eventType: resEvent,
        dedupeKey: 'mcp:remote-sse:sse-evt-1',
        graphId: 'sub-sse',
        disposition: 'started',
      }),
    ]);
    binding.detach();
  });
});
