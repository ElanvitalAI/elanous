import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevProxyRuntimeRef } from '../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../nexus/api/http-server.js';
import type { GraphEvent } from './graph-events.js';
import { appendGraphRunEvent, graphRunEventLedgerPath } from './graph-run-event-ledger.js';
import {
  dispatchGraphExternalSubscriptions,
  listGraphExternalSubscriptions,
  loadGraphExternalSubscribePolicy,
  parseGraphExternalSubscribePolicy,
  registerGraphSseListener,
  removeGraphExternalSubscription,
  saveGraphExternalSubscription,
} from './graph-run-msg-subscriptions.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeEvent(overrides: Partial<GraphEvent> = {}): GraphEvent {
  return {
    eventId: 'ev-1',
    graphId: 'build-flow',
    runId: 'run-alpha',
    sequence: 1,
    type: 'node-end',
    emittedAt: new Date().toISOString(),
    source: { kind: 'node', nodeId: 'verify-step' },
    data: { outcome: 'done', score: 'pass' },
    ...overrides,
  };
}

describe('GRAPH-NODE-SUBSCRIBE-EXTERNAL', () => {
  test('loads declarative YAML policy and rejects invalid policies and unsafe webhook URLs', () => {
    const policy = loadGraphExternalSubscribePolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.allowedChannels).toContain('webhook');
    expect(policy.allowedChannels).toContain('sse');
    expect(() => parseGraphExternalSubscribePolicy(null)).toThrow();
    expect(() => parseGraphExternalSubscribePolicy({ version: 1 })).toThrow();

    const root = mkdtempSync(join(tmpdir(), 'graph-ext-sub-bad-'));
    temps.push(root);
    expect(() =>
      saveGraphExternalSubscription(root, {
        graphId: 'build-flow',
        channel: 'webhook',
        target: 'javascript:alert(1)',
      }),
    ).toThrow(/disallowed webhook protocol/);
  });

  test('dispatches node-change events across graph-wide webhook and SSE subscriptions with node/outcome filters', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-ext-sub-dispatch-'));
    temps.push(root);

    const webhookSub = saveGraphExternalSubscription(root, {
      id: 'sub-hook-1',
      graphId: 'build-flow',
      channel: 'webhook',
      target: 'https://hooks.example.test/node-changed',
      type: 'node-end',
      match: { nodeId: 'verify-step', outcome: 'done' },
    });
    const sseSub = saveGraphExternalSubscription(root, {
      id: 'sub-sse-1',
      graphId: 'build-flow',
      channel: 'sse',
      target: 'ext-client-1',
      type: 'node-end',
      match: { nodeId: 'verify-step' },
    });

    expect(listGraphExternalSubscriptions(root, 'build-flow').map((s) => s.id)).toEqual([
      webhookSub.id,
      sseSub.id,
    ]);

    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    const sseEvents: GraphEvent[] = [];
    const offSse = registerGraphSseListener('ext-client-1', (ev) => {
      sseEvents.push(ev);
    });

    try {
      const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        posted.push({
          url: String(input),
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });
        return new Response('ok', { status: 200 });
      }) as typeof fetch;

      // Non-matching node produces 0 deliveries
      const skipped = await dispatchGraphExternalSubscriptions(
        root,
        makeEvent({ eventId: 'ev-other', source: { kind: 'node', nodeId: 'other-node' } }),
        { fetchFn: mockFetch },
      );
      expect(skipped).toEqual([]);
      expect(posted).toHaveLength(0);
      expect(sseEvents).toHaveLength(0);

      // Matching node on any run of build-flow delivers to both webhook and SSE
      const delivered = await dispatchGraphExternalSubscriptions(
        root,
        makeEvent({ eventId: 'ev-match', runId: 'run-beta' }),
        { fetchFn: mockFetch },
      );
      expect(delivered.every((r) => r.ok)).toBe(true);
      expect(posted).toHaveLength(1);
      expect(posted[0]!.url).toBe('https://hooks.example.test/node-changed');
      expect(posted[0]!.body.nodeId).toBe('verify-step');
      expect(posted[0]!.body.runId).toBe('run-beta');
      expect(sseEvents.map((e) => e.eventId)).toEqual(['ev-match']);
    } finally {
      offSse();
    }

    expect(removeGraphExternalSubscription(root, 'build-flow', webhookSub.id)).toBe(true);
    expect(listGraphExternalSubscriptions(root, 'build-flow').map((s) => s.id)).toEqual([sseSub.id]);
  });

  test('Nexus HTTP /v1/graph-runs/subscriptions and /events endpoints require bearer auth and stream filtered SSE/JSON', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-ext-sub-http-'));
    temps.push(root);
    const ledgerPath = graphRunEventLedgerPath(root, 'build-flow', 'run-http-1');
    mkdirSync(join(root, 'graph-runs', 'build-flow'), { recursive: true });
    appendGraphRunEvent(ledgerPath, makeEvent({ eventId: 'ev-1', runId: 'run-http-1', sequence: 1, source: { kind: 'node', nodeId: 'plan-step' } }));
    appendGraphRunEvent(ledgerPath, makeEvent({ eventId: 'ev-2', runId: 'run-http-1', sequence: 2, source: { kind: 'node', nodeId: 'verify-step' } }));

    const opts = {
      metaApi: { bearerToken: 'owner-token', noAuth: false },
      graphRuns: { root },
    } as unknown as NexusHttpServerOpts;
    const call = (path: string, init: RequestInit = {}) =>
      routeRequest(new Request(`http://nexus.test${path}`, init), opts, {} as never, null, createDevProxyRuntimeRef());
    const authHeaders = { authorization: 'Bearer owner-token', 'content-type': 'application/json' };

    // Unauthenticated rejected 401
    expect((await call('/v1/graph-runs/subscriptions?graphId=build-flow'))!.status).toBe(401);
    expect((await call('/v1/graph-runs/build-flow/run-http-1/events'))!.status).toBe(401);

    // Authenticated POST & GET /v1/graph-runs/subscriptions
    const created = await call('/v1/graph-runs/subscriptions', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        graphId: 'build-flow',
        channel: 'webhook',
        target: 'https://hooks.example.test/watch',
        nodeId: 'verify-step',
        outcome: 'done',
      }),
    });
    expect(created!.status).toBe(201);

    const listed = await call('/v1/graph-runs/subscriptions?graphId=build-flow', { headers: authHeaders });
    expect(listed!.status).toBe(200);
    const listedJson = (await listed!.json()) as { subscriptions: Array<{ target: string }> };
    expect(listedJson.subscriptions.map((s) => s.target)).toEqual(['https://hooks.example.test/watch']);

    // Filtered JSON events
    const evJsonRes = await call('/v1/graph-runs/build-flow/run-http-1/events?node=verify-step', { headers: authHeaders });
    expect(evJsonRes!.status).toBe(200);
    const evJson = (await evJsonRes!.json()) as { events: GraphEvent[] };
    expect(evJson.events.map((e) => e.eventId)).toEqual(['ev-2']);

    // Filtered SSE stream
    const evSseRes = await call('/v1/graph-runs/build-flow/run-http-1/events?node=verify-step&format=sse', { headers: authHeaders });
    expect(evSseRes!.status).toBe(200);
    expect(evSseRes!.headers.get('content-type')).toContain('text/event-stream');
    const sseText = await evSseRes!.text();
    expect(sseText).toContain('id: 2');
    expect(sseText).toContain('event: node-end');
    expect(sseText).toContain('"eventId":"ev-2"');
  });

  test('CLI graph subscribe and subscriptions register and list graph-wide external webhook subscriptions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-ext-sub-cli-'));
    temps.push(root);
    // Keep CLI output and exit state in a child process, not the shared test runner.
    const script = `
      import { Command } from 'commander';
      import { registerGraphCommands } from ${JSON.stringify(new URL('./graph-cli.ts', import.meta.url).href)};
      const program = new Command();
      program.exitOverride();
      registerGraphCommands(program, { root: ${JSON.stringify(root)} });
      await program.parseAsync([
        'node', 'eln', 'graph', 'subscribe', 'build-flow',
        '--webhook', 'https://hooks.example.test/cli-hook',
        '--node', 'verify-step', '--outcome', 'done', '--json',
      ]);
      await program.parseAsync(['node', 'eln', 'graph', 'subscriptions', 'build-flow', '--json']);
    `;
    const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
    const [output, errors, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exitCode, errors }).toEqual({ exitCode: 0, errors: '' });
    const [subJson, listJson] = output.trim().split('\n');
    const subOut = JSON.parse(subJson!) as { channel: string; target: string; graphId: string };
    expect(subOut.channel).toBe('webhook');
    expect(subOut.target).toBe('https://hooks.example.test/cli-hook');
    const listOut = JSON.parse(listJson!) as { subscriptions: Array<{ target: string }> };
    expect(listOut.subscriptions.map((s) => s.target)).toEqual(['https://hooks.example.test/cli-hook']);
  });
});
