import { expect, test } from 'bun:test';
import { lowerGraphV2 } from './lower.js';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../graph-runner/runner.js';
import { getNodeKindRegistration, registerNodeKind, unregisterPluginNodeKind, type NodeKindEntry } from '../graph-kinds/registry.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../graph-runner/capabilities.js';

const graph = (port: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: secret-port, version: 1.0.0, layer: flow, purpose: Bind a connector }
entry: read
nodes:
  - { id: read, type: store, requires: store.read@1${port} }
edges:
  - { from: read, to: done }
terminal: [done]
`;

test('connector names become runtime secret bindings without values', () => {
  const result = lowerGraphV2(graph(', connectors: [api_token]'), { label: 'secret-port' });
  expect(result.errors).toEqual([]);
  expect(result.template?.nodes.find(node => node.nodeId === 'read')?.secrets).toEqual({ api_token: 'api_token' });
});

test('connector entries reject embedded values and leave ordinary nodes unchanged', () => {
  const invalid = lowerGraphV2(graph(', connectors: [{ name: api_token, value: forbidden }]'), { label: 'secret-port' });
  expect(invalid.errors.length).toBeGreaterThan(0);
  const ordinary = lowerGraphV2(graph(''), { label: 'secret-port' });
  expect(ordinary.errors).toEqual([]);
  expect(ordinary.template?.nodes.find(node => node.nodeId === 'read')?.secrets).toBeUndefined();
});

test('lowered connector binds only during capability dispatch and is redacted from the run state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'connector-port-'));
  try {
    const path = join(dir, 'graph.yaml');
    const source = graph(', connectors: [api_token]');
    writeFileSync(path, source);
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
    const secret = 'port-secret-not-for-ledger';
    let received: string | undefined;
    const registry = registerGraphCapabilityProviderDeclaration(
      registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'store.read@1', input: { type: 'object' }, output: { type: 'object' } }),
      { id: 'boundary-store', provides: ['store.read@1'], tier: 'free', invoke: ({ secrets }) => {
        received = secrets?.api_token;
        return { ok: true, outcome: 'ok', result: { echoed: secret } };
      } },
    );
    const result = await runGraph(path, { runId: 'connector-run', deps: {
      root: join(dir, 'state'), capabilityProviders: registry,
      resolveGraphSecret: async name => name === 'api_token' ? secret : undefined,
    } });
    expect(result.status).toBe('done');
    expect(received).toBe(secret);
    expect(readFileSync(result.statePath, 'utf8')).not.toContain(secret);
    expect(readFileSync(path, 'utf8')).not.toContain(secret);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── CANVAS-PORT-SECRET E1 · U1 ────────────────────────────────────────────────────────────────────────────────────────
const SLACK_KIND: NodeKindEntry = {
  graph: 'harness',
  kind: 'port-secret-sim:slack-post',
  plugin: 'port-secret-sim',
  description: 'Post a message with the slack connector',
  core: false,
  schema: { type: 'object', required: ['text'] },
  egress: { hosts: ['slack.example.test'] },
  secrets: ['slack'],
  run: { http: { method: 'POST', url: 'https://slack.example.test/api/chat.postMessage', headers: { Authorization: 'Bearer {{secrets.slack}}' }, body: '{"text":"{{inputs.text}}"}' } },
};

function withSlackKind<T>(body: () => Promise<T>): Promise<T> {
  expect(registerNodeKind(SLACK_KIND)).toEqual({ ok: true });
  const registered = getNodeKindRegistration('harness', SLACK_KIND.kind)!;
  return body().finally(() => { expect(unregisterPluginNodeKind('harness', SLACK_KIND.kind, SLACK_KIND.plugin!, registered)).toBe(true); });
}

const portGraph = `apiVersion: elanous.dev/graph/v2
graph: { id: port-secret-sim, version: 1.0.0, layer: flow, purpose: connector slack reaches the http node only }
entry: post
nodes:
  - id: post
    type: ${SLACK_KIND.kind}
    connectors: [slack]
    with: { text: "$input.text" }
  - { id: keep, type: store, requires: store.read@1 }
edges:
  - { from: post, on: outcome, map: { ok: keep, fail: failed, needs-human: failed } }
  - { from: keep, on: outcome, map: { ok: done, fail: failed } }
terminal: [done, failed]
`;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

async function runPortScene(resolve: (name: string) => Promise<string | undefined>, runId: string) {
  const dir = mkdtempSync(join(tmpdir(), 'connector-port-sim-'));
  const path = join(dir, 'graph.yaml');
  writeFileSync(path, portGraph);
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  // The canvas sidecar (CANVAS-LAYOUT-FILE): coordinates only — it is part of what must never carry the value.
  writeFileSync(join(dir, 'graph.layout.yaml'), 'apiVersion: elanous.dev/graph-layout/v1\ngraph: port-secret-sim\nnodes:\n  post: { x: 0, y: 0 }\n  keep: { x: 240, y: 0 }\n');
  const seen = { fetches: [] as Array<{ url: string; auth?: string }>, storeSecrets: [] as unknown[], providerCalls: 0 };
  const registry = registerGraphCapabilityProviderDeclaration(
    registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'store.read@1', input: { type: 'object' }, output: { type: 'object' } }),
    { id: 'boundary-store', provides: ['store.read@1'], tier: 'free', invoke: ({ secrets }) => {
      seen.providerCalls += 1;
      seen.storeSecrets.push(secrets);
      return { ok: true, outcome: 'ok', result: { kept: true } };
    } },
  );
  const logLines: string[] = [];
  const originals = { error: console.error, warn: console.warn, log: console.log, info: console.info };
  for (const channel of ['error', 'warn', 'log', 'info'] as const) console[channel] = (...args: unknown[]) => { logLines.push(args.map(String).join(' ')); };
  try {
    const state = await runGraph(path, { runId, input: { text: 'hello' }, deps: {
      root: join(dir, 'state'), capabilityProviders: registry,
      resolveGraphSecret: resolve,
      toolNode: {
        egressAllowlist: ['slack.example.test'],
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
          seen.fetches.push({ url: String(input), auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      },
    } });
    return { dir, state, seen, logLines };
  } finally {
    Object.assign(console, originals);
  }
}

test('E1: a connector the vault does not hold → the node never runs and exits needs-human with a «connect slack» card', async () => {
  // Vault scenes without a usable slack value: empty · empty string · only another connector · the vault lookup itself fails.
  const vaults: Array<(name: string) => Promise<string | undefined>> = [
    async () => undefined,
    async (name) => (name === 'slack' ? '' : undefined),
    async (name) => (name === 'github' ? 'ghp-other-connector' : undefined),
    async () => { throw new Error('vault offline'); },
  ];
  let passed = 0;
  await withSlackKind(async () => {
    for (const [index, resolve] of vaults.entries()) {
      const { dir, state, seen } = await runPortScene(resolve, `port-e1-${index}`);
      try {
        expect(seen.fetches).toEqual([]); // the http node did not run
        expect(seen.providerCalls).toBe(0); // nothing after it ran either
        const post = state.nodes.find((node) => node.nodeId === 'post')!;
        const output = JSON.parse(String(post.output)) as { outcome: string; card: unknown };
        expect(output.outcome).toBe('needs-human');
        expect(output.card).toEqual({ kind: 'connect', connector: 'slack', title: 'connect slack' });
        expect(state.status).toBe('failed'); // routed through the declared needs-human edge
        expect(state.path).toEqual(['post', 'failed']);
        passed += 1;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
  expect(passed).toBe(vaults.length);
  console.info(`[CANVAS-PORT-SECRET] E1 scenes=${vaults.length} passed=${passed}`);
});

test('U1: a synthetic run with connector slack injects the value into the http node only; ledger · layout · logs hold no value', async () => {
  // Value shapes that stress redaction: plain token · JSON-ish · URL-ish · multi-line · unicode.
  const values = ['xoxb-synthetic-port-value-7f3a', '{"k":"sk-json-like-91"}', 'https://user:pw@hook.example.test/T0/B0/x', 'line-one\nline-two-secret', 'tok-ünïcødé-é9'];
  let passed = 0;
  await withSlackKind(async () => {
    for (const [index, value] of values.entries()) {
      const { dir, state, seen, logLines } = await runPortScene(async (name) => (name === 'slack' ? value : undefined), `port-u1-${index}`);
      try {
        expect(state.status).toBe('done');
        expect(seen.fetches).toEqual([{ url: 'https://slack.example.test/api/chat.postMessage', auth: `Bearer ${value}` }]);
        expect(seen.storeSecrets).toEqual([undefined]); // the node without a connector got nothing
        const files = filesUnder(dir);
        expect(files.some((file) => file === state.statePath)).toBe(true);
        expect(files.some((file) => file.endsWith('graph.layout.yaml'))).toBe(true);
        // The raw value, its JSON-escaped spelling, and every line of a multi-line value must be absent everywhere.
        const needles = [value, JSON.stringify(value).slice(1, -1), ...value.split('\n').filter((line) => line !== value)];
        for (const file of files) {
          const text = readFileSync(file, 'utf8');
          for (const needle of needles) expect(text).not.toContain(needle);
        }
        for (const needle of needles) expect(logLines.join('\n')).not.toContain(needle);
        passed += 1;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
  expect(passed).toBe(values.length);
  console.info(`[CANVAS-PORT-SECRET] U1 scenes=${values.length} passed=${passed}`);
});
