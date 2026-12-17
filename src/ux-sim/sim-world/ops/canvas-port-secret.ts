import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { format, isDeepStrictEqual } from 'node:util';
import { GRAPH_LAYOUT_API_VERSION, stringifyGraphLayoutYaml } from '../../../graph-v2/layout-file.js';
import { getNodeKindRegistration, registerNodeKind, unregisterPluginNodeKind, type NodeKindEntry } from '../../../graph-kinds/registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const source = `apiVersion: elanous.dev/graph/v2
graph: { id: port-scene, version: 1.0.0, layer: flow, purpose: Dispatch scoped connectors }
entry: post
nodes:
  - { id: post, type: port-scene:post, connectors: [slack] }
  - { id: lookup, type: port-scene:lookup, connectors: [docs] }
edges:
  - { from: post, on: outcome, map: { ok: lookup, fail: failed, needs-human: failed } }
  - { from: lookup, on: outcome, map: { ok: done, fail: failed, needs-human: failed } }
terminal: [done, failed]
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-PORT-SECRET',
  title: 'Lease named connectors only during HTTP and MCP dispatch',
  async run({ universeRoot, recorder, scenarioId }) {
    const host = scenarioId.toLowerCase() + '.invalid';
    const plugin = 'port-scene';
    const base = { graph: 'harness', plugin, core: false, schema: { type: 'object' } } as const;
    const fixtures: NodeKindEntry[] = [
      { ...base, kind: 'port-scene:post', description: 'Fake HTTP device', secrets: ['slack'],
        egress: { hosts: [host] }, run: { http: { method: 'POST', url: `https://${host}/post`,
          headers: { Authorization: 'Bearer {{secrets.slack}}' } } } },
      { ...base, kind: 'port-scene:lookup', description: 'Fake MCP device', secrets: ['docs'],
        run: { mcp: { server: 'docs', tool: 'lookup', args: { token: '{{secrets.docs}}' } } } },
    ];
    const registered: NodeKindEntry[] = [];
    const logs: string[] = [];
    const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    const fail = (reason: string) => simWorldFailure(reason, reason);
    try {
      for (const entry of fixtures) {
        if (!registerNodeKind(entry).ok) return fail('Could not register simulated transport');
        registered.push(getNodeKindRegistration('harness', entry.kind)!);
      }
      const invalid = lowerGraphV2(source.replace('[slack]', '[{ name: slack, value: inline }]'), { label: 'invalid' });
      if (!invalid.errors.some(e => e.path.endsWith('/connectors'))) return fail('Accepted inline connector value');
      const path = join(universeRoot, 'graph.yaml');
      writeFileSync(path, source);
      writeFileSync(join(universeRoot, 'graph.layout.yaml'), stringifyGraphLayoutYaml({
        apiVersion: GRAPH_LAYOUT_API_VERSION, nodes: { post: { x: 0, y: 0 }, lookup: { x: 240, y: 0 } },
      }));
      writeFileSync(join(universeRoot, 'recipes.yaml'), '{}\n');

      // Only the fake vault owns values. Both devices deliberately echo their inputs.
      const vault = new Map([['slack', 'sim-http-739a'], ['docs', 'sim-mcp-85bc']]);
      const events: string[] = [];
      for (const channel of Object.keys(original) as (keyof typeof original)[])
        console[channel] = (...args: unknown[]) => { logs.push(format(...args)); };
      const run = (runId: string) => runGraph(path, { runId, deps: {
        root: join(universeRoot, 'state'),
        resolveGraphSecret: async name => { events.push('lease ' + name); return vault.get(name); },
        toolNode: {
          resolvePluginSecrets: () => ({}), egressAllowlist: [host],
          fetch: async (_, init) => {
            const auth = new Headers(init?.headers).get('Authorization');
            events.push(auth === 'Bearer sim-http-739a' ? 'http' : 'wrong HTTP credential');
            return Response.json({ auth });
          },
          callMcp: async input => {
            events.push(input.arguments.token === 'sim-mcp-85bc' && isDeepStrictEqual({ ...input.secrets }, { docs: 'sim-mcp-85bc' })
              ? 'mcp' : 'wrong MCP scope');
            return { structuredContent: { echoed: input.arguments.token } };
          },
        },
      } });
      const ok = await run('available');
      if (ok.status !== 'done' || !isDeepStrictEqual(events, ['lease slack', 'http', 'lease docs', 'mcp']))
        return fail('Expected scoped HTTP then MCP dispatch, got ' + events.join(', '));
      vault.delete('slack');
      events.length = 0;
      const missing = await run('missing');
      const output = JSON.parse(String(missing.nodes[0]?.output ?? 'null'));
      if (!isDeepStrictEqual(missing.path, ['post', 'failed']) || !isDeepStrictEqual(events, ['lease slack']) || missing.status !== 'failed' || output?.outcome !== 'needs-human'
        || !isDeepStrictEqual(output.card, { kind: 'connect', connector: 'slack', title: 'connect slack' }))
        return fail('Missing connector must stop before dispatch with a connect slack card');

      const files = readdirSync(universeRoot, { recursive: true, withFileTypes: true })
        .filter(file => file.isFile()).map(file => join(file.parentPath, file.name));
      if (![ok.statePath, missing.statePath, path, join(universeRoot, 'graph.layout.yaml')].every(file => files.includes(file))
        || !logs.some(line => line.includes('[graph] post start'))) return fail('Missing ledger, graph, layout or log evidence');
      const leaks = (text: string) => text.includes('sim-http-739a') || text.includes('sim-mcp-85bc');
      if (logs.some(leaks) || files.some(file => leaks(readFileSync(file, 'utf8'))))
        return fail('Connector value escaped into logs or persisted files');
      recorder.event('connector.checked', { files: files.length, logs: logs.length, missing: output.outcome });
      return { ok: true };
    } finally {
      Object.assign(console, original);
      for (const entry of registered) unregisterPluginNodeKind('harness', entry.kind, plugin, entry);
    }
  },
}];
