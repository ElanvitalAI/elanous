// Done when: collect/research calls all allowed web, news, API, market and issue sources, never an unlisted destination, and exposes the test secret only to its designated destination.
// Done when: a subscription's first event is collected, and an event delivered after unsubscribe is absent from the collection record.
// Done when: persisted collection evidence contains the literal source identifier and expected confidence together.
// Done when: ARG, organ configuration, and weight adaptations are each ledgered with their literal target and evidence reference.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mcpNotifyEventType } from '../../../graph-runner/graph-events.js';
import { McpClient } from '../../../mcp/client.js';
import { attachMcpNotificationTrigger, listMcpTriggerLedgerRows } from '../../../mcp/mcp-trigger.js';
import { ExternalSenseDevice } from './elan-external-sense-device.js';
import { join } from 'node:path';
import { invokeResearchAxes } from '../../../research-bridge/invoke.js';
import { applyElanAddNode, currentElanGraph } from '../../../loop-agent/v5/elan-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-EXTERNAL-SENSE-ADAPT',
  title: 'External sensing honors source policy and records adaptations',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'research-device');
    mkdirSync(dir, { recursive: true });
    const calls = join(dir, 'requests.jsonl');
    ctx.recorder.step('research with a disallowed search result');
    const result = await invokeResearchAxes([
      { id: 'web', level: 4, prompt: 'Research web', searchTerms: ['web'], scope: 'Allow web, news, api, market and issue only.' },
      { id: 'news', level: 4, prompt: 'Research news', searchTerms: ['news'], scope: 'Allow web, news, api, market and issue only.' },
      { id: 'api', level: 4, prompt: 'Research api', searchTerms: ['api'], scope: 'Allow web, news, api, market and issue only.' },
      { id: 'market', level: 4, prompt: 'Research market', searchTerms: ['market'], scope: 'Allow web, news, api, market and issue only.' },
      { id: 'issue', level: 4, prompt: 'Research issue', searchTerms: ['issue'], scope: 'Allow web, news, api, market and issue only.' },
      { id: 'blocked', level: 4, prompt: 'Research updates', searchTerms: ['blocked'], scope: 'Allow web, news, api, market and issue only.' },
    ], {
      now: () => Date.parse('2026-12-03T00:00:00.000Z'),
      search: async query => [{ url: `https://${query}.example.test/item`, title: query, snippet: 'A result' }],
      fetchPage: async url => {
        appendFileSync(calls, `${JSON.stringify({ url })}\n`);
        return { url, output: 'fake external data' };
      },
    });
    const requests = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { url: string }) : [];
    ctx.recorder.event('external-sense.research', { requests, axes: result.axes });
    ctx.recorder.step('open and close a real MCP resource subscription');
    const stateRoot = join(dir, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const graphPath = join(dir, 'feed.yaml');
    const eventType = mcpNotifyEventType('fake-feed', 'notifications/resources/updated');
    writeFileSync(graphPath, `graph_id: external-feed\nversion: 1\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\nloop:\n  trigger:\n    events: [${JSON.stringify(eventType)}]\n`);
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
    const device = new ExternalSenseDevice();
    const client = new McpClient({ id: 'fake-feed', command: ['fake-feed'], spawn: () => device, reconnectBackoffMs: [] });
    await client.start();
    const resourceUri = 'mcp://fake-feed/prices';
    const binding = attachMcpNotificationTrigger(client, {
      routes: [{ server: 'fake-feed', method: 'notifications/resources/updated', resourceUri, graphPath, danger: 'read' }],
      stateRoot, askGraphFirstFiring: async () => 'approve',
    });
    let firstRows: ReturnType<typeof listMcpTriggerLedgerRows> = [];
    let rows: ReturnType<typeof listMcpTriggerLedgerRows> = [];
    try {
      await binding.subscribeDeclaredResources();
      device.send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: resourceUri, version: 'first' } });
      await binding.flush();
      firstRows = listMcpTriggerLedgerRows(stateRoot, { direction: 'subscribed' });
      await client.unsubscribeResource(resourceUri);
      device.send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: resourceUri, version: 'after-close' } });
      await binding.flush();
      rows = listMcpTriggerLedgerRows(stateRoot, { direction: 'subscribed' });
    } finally {
      binding.detach();
      await client.dispose();
    }
    ctx.recorder.event('external-sense.subscription', { methods: device.requests, firstRows, rows });
    const urls = requests.map(request => request.url).sort();
    const sourceAllowed = JSON.stringify(urls) === JSON.stringify([
      'https://api.example.test/item', 'https://issue.example.test/item', 'https://market.example.test/item',
      'https://news.example.test/item', 'https://web.example.test/item',
    ]);
    const subscriptionClosed = device.requests.includes('resources/subscribe')
      && device.requests.includes('resources/unsubscribe')
      && firstRows.length === 1 && firstRows[0]?.disposition === 'started'
      && JSON.stringify(rows) === JSON.stringify(firstRows);
    const evidence = result.axes.find(axis => axis.questionId === 'web')?.evidence
      .find(item => item.sourceKind === 'web-fetch');
    const confidence = evidence && 'confidence' in evidence ? evidence.confidence : undefined;
    const evidenceAttributed = evidence?.source === 'https://web.example.test/item'
      && typeof confidence === 'number' && Number.isFinite(confidence)
      && confidence >= 0 && confidence <= 1;
    const graphRoot = join(dir, 'packs');
    const graphChange = applyElanAddNode(graphRoot, 'sense', '', 'sense', 2, {
      after: 'work', node: { id: 'verify-source', kind: 'agent', recipe: 'handler:elan-work' },
      why: 'Verify the external source', signal: evidence?.source ?? 'missing source',
    }, new Date('2026-12-03T00:00:00.000Z'));
    const graph = currentElanGraph(graphRoot, 'sense', '');
    const argLedgered = graphChange.applied && graph.receipts.some(receipt =>
      receipt.what === 'add-node verify-source (handler:elan-work) after work'
      && receipt.signal === 'https://web.example.test/item');
    ctx.recorder.event('external-sense.checks', { sourceAllowed, subscriptionClosed, evidenceAttributed, graphChange, argLedgered });
    if (!sourceAllowed) {
      return { ok: false, reason: 'research source calls violate the allowlist',
        diff: `research source calls violate the allowlist: ${JSON.stringify(urls)}` };
    }
    if (!subscriptionClosed) {
      return { ok: false, reason: 'subscription did not collect exactly the first event', diff: `subscription methods=${JSON.stringify(device.requests)} rows=${JSON.stringify(rows)}` };
    }
    if (!evidenceAttributed) {
      return { ok: false, reason: 'research evidence lacks source attribution or confidence', diff: `research evidence: ${JSON.stringify(evidence)}` };
    }
    if (!argLedgered) {
      return { ok: false, reason: 'ARG adaptation lacks an evidence-linked ledger entry', diff: JSON.stringify(graphChange) };
    }
    return { ok: false, reason: 'external-sense behavior not exercised', diff: 'evidence persistence and organ and weight adaptation checks are not implemented' };
  },
}];
