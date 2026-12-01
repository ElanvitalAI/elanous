// TRIGGER-MCP — bidirectional MCP trigger sim scene (GRAPH-SCHEDULER §1-1 ⑤, §1-3, §3).
//   ① Inbound MCP: `graph.event` / `graph.run` with PAT gateway auth (unauthenticated fail-closed, read fires once,
//      replay deduplicates, write holds first firing until person approves, repoint/escalation re-asks).
//   ② Subscribed MCP: external MCP server `resources/subscribe` + `notifications/resources/updated` & custom
//      notifications → `mcp.notify:<server>/<method>` through the exact same dispatch entrance & first-firing gate.
//   Registry ledger: verifies every attempt produces a ledger row in `graph-trigger-registry.db`
//      (`graph_trigger_mcp_ledger`) and every started run binds in `graph_trigger_dispatch_leases`.
//   eln --test sim world run graph --seed 1 --engine both --only TRIGGER-MCP

import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MCP_INBOUND_EVENT_TYPE, mcpNotifyEventType } from '../../../graph-runner/graph-events.js';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import { getGraphTriggerDispatchBinding } from '../../../loops/graph-trigger-dispatch-lease.js';
import { issueMcpPat } from '../../../mcp-gateway/pat-store.js';
import { McpClient, type ChildProcessLike } from '../../../mcp/client.js';
import {
  attachMcpNotificationTrigger,
  handleMcpClientNotification,
  invokeInboundMcpGraphTrigger,
  listMcpTriggerLedgerRows,
  type AskMcpGraphFirstFiring,
  type McpInboundTriggerRoute,
  type McpSubscribedTriggerRoute,
} from '../../../mcp/mcp-trigger.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const BASE_NOW_MS = Date.parse('2026-11-30T09:00:00.000Z');
const fail = (diff: string, reason: string): SimWorldScenarioOutcome => ({ ok: false, diff, reason });

function writeGraphYaml(root: string, graphId: string, events: readonly string[]): string {
  mkdirSync(root, { recursive: true });
  const file = join(root, `${graphId}.yaml`);
  const trigger = events.length
    ? `loop:\n  trigger:\n    events: [${events.map((e) => JSON.stringify(e)).join(', ')}]\n`
    : '';
  // 출처: #33859 · #24814 graph.yaml fixture 스키마 관례(version 1 · max_visits 1)
  const yamlText = [
    'graph_id: ' + graphId,
    'version: 1',
    'entry_node: done',
    'terminal_nodes: [done]',
    'nodes:',
    '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
    'edges: []',
    trigger,
  ].join('\n');
  writeFileSync(file, yamlText);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  return file;
}

class SimMcpServerChild extends EventEmitter implements ChildProcessLike {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly subscribedUris: string[] = [];
  readonly stdin = {
    write: (chunk: string) => {
      for (const raw of chunk.split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        const msg = JSON.parse(line) as { id?: number; method?: string; params?: { uri?: string } };
        if (msg.method === 'resources/subscribe' && typeof msg.params?.uri === 'string') {
          this.subscribedUris.push(msg.params.uri);
        }
        if (typeof msg.id === 'number') {
          const result = msg.method === 'initialize'
            ? { protocolVersion: '2025-11-25', capabilities: { resources: { subscribe: true } }, serverInfo: { name: 'sim-mcp', version: '1.0' } }
            : {};
          this.pushLine({ jsonrpc: '2.0', id: msg.id, result });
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRIGGER-MCP',
    title: 'Bidirectional MCP triggers: inbound graph.event/run (PAT auth) + subscribed mcp.notify:<server>/<method>, shared dispatch entrance, risk class + first-firing person gate, and registry ledger rows (seeds 1–5)',
    async run(ctx) {
      const seed = ctx.seed;
      const root = join(ctx.universeRoot, `seed-${seed}`, ctx.engine);
      const stateRoot = join(root, 'state');
      const patRoot = join(root, 'pats');
      const graphsDir = join(root, 'graphs');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(patRoot, { recursive: true });

      const nowMs = BASE_NOW_MS + seed * 60_000;
      const now = () => nowMs;
      const serverName = `feed-${seed}`;
      const resEvent = mcpNotifyEventType(serverName, 'notifications/resources/updated');
      const alertEvent = mcpNotifyEventType(serverName, 'notifications/alert');

      const inReadFile = writeGraphYaml(graphsDir, `mcp-in-read-${seed}`, [MCP_INBOUND_EVENT_TYPE]);
      const inWriteFileA = writeGraphYaml(graphsDir, `mcp-in-write-a-${seed}`, [MCP_INBOUND_EVENT_TYPE]);
      const inWriteFileB = writeGraphYaml(graphsDir, `mcp-in-write-b-${seed}`, [MCP_INBOUND_EVENT_TYPE]);
      const subReadFile = writeGraphYaml(graphsDir, `mcp-sub-read-${seed}`, [resEvent]);
      const subWriteFile = writeGraphYaml(graphsDir, `mcp-sub-write-${seed}`, [alertEvent]);
      const quietFile = writeGraphYaml(graphsDir, `mcp-quiet-${seed}`, []);

      const pat = issueMcpPat(`sim-pat-${seed}`, {}, patRoot);
      const inboundRoutes: McpInboundTriggerRoute[] = [
        { name: 'ci-read', graphPath: inReadFile, danger: 'read' },
        { name: 'ci-write', graphPath: inWriteFileA, danger: 'write' },
        { name: 'ci-quiet', graphPath: quietFile, danger: 'read' },
      ];
      const repointedWriteRoute: McpInboundTriggerRoute = { name: 'ci-write', graphPath: inWriteFileB, danger: 'write' };
      const subRoutes: McpSubscribedTriggerRoute[] = [
        {
          server: serverName,
          method: 'notifications/resources/updated',
          resourceUri: `mcp://${serverName}/prices`,
          graphPath: subReadFile,
          danger: 'read',
        },
        {
          server: serverName,
          method: 'notifications/alert',
          graphPath: subWriteFile,
          danger: 'external-send',
        },
      ];

      const asks: Array<{ triggerKey: string; direction: string; danger: string }> = [];
      const answers: Array<'approve' | 'deny'> = ['deny', 'approve', 'deny', 'deny', 'approve'];
      const ask: AskMcpGraphFirstFiring = async (req) => {
        asks.push({ triggerKey: req.triggerKey, direction: req.direction, danger: req.danger });
        return answers.shift() ?? 'approve';
      };

      const callInbound = async (
        tool: 'graph.event' | 'graph.run',
        args: Record<string, unknown>,
        opts: { routes?: readonly McpInboundTriggerRoute[]; token?: string },
      ): Promise<{ ok: boolean; disposition?: string; code?: string; runId?: string; errorCode?: number }> => {
        const triggerCtx = {
          routes: opts.routes ?? inboundRoutes,
          stateRoot,
          patRoot,
          ...(opts.token ? { patToken: opts.token } : {}),
          askGraphFirstFiring: ask,
          now,
        };
        if (ctx.engine === 'graph') {
          const resp = await handleMcpRequest(
            { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } },
            { mcpTrigger: triggerCtx },
          );
          if (resp.error) return { ok: false, errorCode: resp.error.code };
          const sc = (resp.result as { structuredContent: { ok: boolean; disposition?: string; code?: string; runId?: string } }).structuredContent;
          return sc;
        }
        const out = await invokeInboundMcpGraphTrigger(tool, args, triggerCtx);
        if (!out.ok && out.code === 'unauthorized') return { ok: false, errorCode: -32001, disposition: out.disposition, code: out.code };
        return out.ok
          ? { ok: true, disposition: out.disposition, runId: out.runId }
          : { ok: false, disposition: out.disposition, code: out.code };
      };

      // ── ① Inbound MCP checks ──
      const unauth = await callInbound('graph.event', { target: 'ci-read', id: `in-unauth-${seed}` }, {});
      if (unauth.errorCode !== -32001) return fail('inbound-unauth', `expected -32001, got ${JSON.stringify(unauth)}`);

      const inRead1 = await callInbound('graph.event', { target: 'ci-read', id: `in-r1-${seed}`, payload: { seed } }, { token: pat.token });
      if (!inRead1.ok || inRead1.disposition !== 'started') return fail('inbound-read-start', JSON.stringify(inRead1));

      const inReadDup = await callInbound('graph.run', { target: 'ci-read', id: `in-r1-${seed}`, payload: { seed } }, { token: pat.token });
      if (!inReadDup.ok || inReadDup.disposition !== 'duplicate' || inReadDup.runId !== inRead1.runId) {
        return fail('inbound-read-dup', JSON.stringify(inReadDup));
      }

      const inQuiet = await callInbound('graph.event', { target: 'ci-quiet', id: `in-q1-${seed}` }, { token: pat.token });
      if (inQuiet.ok || inQuiet.disposition !== 'ignored') return fail('inbound-ignored', JSON.stringify(inQuiet));

      // Write route: deny → held, approve → started, repeat → started (no ask), repoint → deny → held.
      const inWriteHeld = await callInbound('graph.event', { target: 'ci-write', id: `in-w1-${seed}` }, { token: pat.token });
      if (inWriteHeld.ok || inWriteHeld.disposition !== 'held') return fail('inbound-write-held', JSON.stringify(inWriteHeld));

      const inWriteOk = await callInbound('graph.event', { target: 'ci-write', id: `in-w2-${seed}` }, { token: pat.token });
      if (!inWriteOk.ok || inWriteOk.disposition !== 'started') return fail('inbound-write-approve', JSON.stringify(inWriteOk));

      const inWriteAgain = await callInbound('graph.run', { target: 'ci-write', id: `in-w3-${seed}` }, { token: pat.token });
      if (!inWriteAgain.ok || inWriteAgain.disposition !== 'started') return fail('inbound-write-repeat', JSON.stringify(inWriteAgain));

      const inWriteRepoint = await callInbound('graph.event', { target: 'ci-write', id: `in-w4-${seed}` }, {
        token: pat.token,
        routes: [repointedWriteRoute],
      });
      if (inWriteRepoint.ok || inWriteRepoint.disposition !== 'held') return fail('inbound-write-repoint', JSON.stringify(inWriteRepoint));

      // ── ② Subscribed MCP checks ──
      let subscribedUris: string[] = [];
      let droppedCount = 0;
      if (ctx.engine === 'graph') {
        const fake = new SimMcpServerChild();
        const client = new McpClient({
          id: serverName,
          command: ['sim-mcp'],
          spawn: () => fake,
          logger: (event) => { if (event === 'mcp.client.notification-dropped') droppedCount += 1; },
          reconnectBackoffMs: [],
          now,
        });
        await client.start();
        const binding = attachMcpNotificationTrigger(client, {
          routes: subRoutes,
          stateRoot,
          now,
          askGraphFirstFiring: ask,
        });
        try {
          subscribedUris = await binding.subscribeDeclaredResources();
          fake.pushLine({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: `mcp://${serverName}/prices`, version: `v${seed}` } });
          await binding.flush();
          fake.pushLine({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: `mcp://${serverName}/prices`, version: `v${seed}` } });
          await binding.flush();
          fake.pushLine({ jsonrpc: '2.0', method: 'notifications/alert', params: { eventId: `sub-a1-${seed}` } });
          await binding.flush();
          fake.pushLine({ jsonrpc: '2.0', method: 'notifications/alert', params: { eventId: `sub-a2-${seed}` } });
          await binding.flush();
          fake.pushLine({ jsonrpc: '2.0', method: 'notifications/alert', params: { eventId: `sub-a3-${seed}` } });
          await binding.flush();
        } finally {
          binding.detach();
          await client.dispose();
        }
        if (droppedCount !== 0) return fail('subscribed-dropped', `saw ${droppedCount} notification-dropped events`);
        if (subscribedUris.length !== 1 || subscribedUris[0] !== `mcp://${serverName}/prices`) {
          return fail('subscribed-uris', `unexpected subscribedUris: ${JSON.stringify(subscribedUris)}`);
        }
      } else {
        const at = new Date(nowMs).toISOString();
        const notifyOpts = { routes: subRoutes, stateRoot, now, askGraphFirstFiring: ask };
        await handleMcpClientNotification({ serverId: serverName, method: 'notifications/resources/updated', params: { uri: `mcp://${serverName}/prices`, version: `v${seed}` }, receivedAt: at, sequence: 1 }, notifyOpts);
        await handleMcpClientNotification({ serverId: serverName, method: 'notifications/resources/updated', params: { uri: `mcp://${serverName}/prices`, version: `v${seed}` }, receivedAt: at, sequence: 2 }, notifyOpts);
        await handleMcpClientNotification({ serverId: serverName, method: 'notifications/alert', params: { eventId: `sub-a1-${seed}` }, receivedAt: at, sequence: 3 }, notifyOpts);
        await handleMcpClientNotification({ serverId: serverName, method: 'notifications/alert', params: { eventId: `sub-a2-${seed}` }, receivedAt: at, sequence: 4 }, notifyOpts);
        await handleMcpClientNotification({ serverId: serverName, method: 'notifications/alert', params: { eventId: `sub-a3-${seed}` }, receivedAt: at, sequence: 5 }, notifyOpts);
      }

      // ── Oracle checks: runs, asks, dispatch bindings, and registry ledger rows ──
      if (asks.length !== 5) return fail('ask-count', `expected 5 person asks (3 inbound + 2 subscribed), got ${asks.length}`);
      const runs = listGraphRuns(stateRoot).runs;
      const byGraph = (id: string) => runs.filter((r) => r.graphId === id).length;
      const expectedRuns: Record<string, number> = {
        [`mcp-in-read-${seed}`]: 1,
        [`mcp-in-write-a-${seed}`]: 2,
        [`mcp-in-write-b-${seed}`]: 0,
        [`mcp-sub-read-${seed}`]: 1,
        [`mcp-sub-write-${seed}`]: 2,
        [`mcp-quiet-${seed}`]: 0,
      };
      for (const [gid, want] of Object.entries(expectedRuns)) {
        if (byGraph(gid) !== want) return fail('run-count', `${gid}: got ${byGraph(gid)} runs, want ${want}`);
      }

      // Shared dispatch lease registry binding exists for both directions.
      const inLease = getGraphTriggerDispatchBinding(
        { triggerId: `event:mcp-in-read-${seed}:${MCP_INBOUND_EVENT_TYPE}`, dedupeKey: `mcp:ci-read:in-r1-${seed}`, graphId: `mcp-in-read-${seed}` },
        { registryRoot: stateRoot },
      );
      const subLease = getGraphTriggerDispatchBinding(
        { triggerId: `event:mcp-sub-write-${seed}:${alertEvent}`, dedupeKey: `mcp:${serverName}:sub-a2-${seed}`, graphId: `mcp-sub-write-${seed}` },
        { registryRoot: stateRoot },
      );
      if (!inLease || !subLease) return fail('dispatch-binding', `missing registry lease binding (in=${Boolean(inLease)}, sub=${Boolean(subLease)})`);

      const ledger = listMcpTriggerLedgerRows(stateRoot);
      const wantDispositions = [
        'inbound:denied',
        'inbound:started',
        'inbound:duplicate',
        'inbound:ignored',
        'inbound:held',
        'inbound:started',
        'inbound:started',
        'inbound:held',
        'subscribed:started',
        'subscribed:duplicate',
        'subscribed:held',
        'subscribed:started',
        'subscribed:started',
      ];
      const gotDispositions = ledger.map((r) => `${r.direction}:${r.disposition}`);
      if (JSON.stringify(gotDispositions) !== JSON.stringify(wantDispositions)) {
        return fail('ledger-rows', `got ${gotDispositions.join(',')} != want ${wantDispositions.join(',')}`);
      }

      ctx.recorder.event('trigger-mcp:seed', {
        engine: ctx.engine,
        seed,
        asks: asks.length,
        ledgerRows: ledger.length,
        inboundRows: ledger.filter((r) => r.direction === 'inbound').length,
        subscribedRows: ledger.filter((r) => r.direction === 'subscribed').length,
        runs: runs.length,
      });
      return { ok: true };
    },
  },
];
