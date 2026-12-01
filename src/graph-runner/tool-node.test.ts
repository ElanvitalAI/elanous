import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPluginNodes } from '../graph-kinds/plugin-nodes.js';
import {
  getNodeKind,
  getNodeKindRegistration,
  registerNodeKind,
  unregisterPluginNodeKind,
  type NodeKindEntry,
} from '../graph-kinds/registry.js';
import type { PluginManifest } from '../plugins/core/manifest.js';
import { runGraph } from './runner.js';
import { checkToolEgressUrl, executeGraphToolNode } from './tool-node.js';

const tempDirs: string[] = [];
const registeredKinds: Array<{ graph: 'harness' | 'workflow'; kind: string; plugin: string; entry: NodeKindEntry }> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function trackKind(graph: 'harness' | 'workflow', kind: string, plugin: string): void {
  const entry = getNodeKindRegistration(graph, kind);
  if (entry) registeredKinds.push({ graph, kind, plugin, entry });
}

function registerTracked(entry: NodeKindEntry): void {
  const res = registerNodeKind(entry);
  expect(res).toEqual({ ok: true });
  trackKind(entry.graph, entry.kind, entry.plugin!);
}

afterEach(() => {
  for (const item of registeredKinds.splice(0).reverse()) {
    unregisterPluginNodeKind(item.graph, item.kind, item.plugin, item.entry);
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GRAPH-TOOL-NODE: loadPluginNodes unblocks declarative run (bash|http|skill|mcp|cft), egress, and secrets on harness nodes', () => {
  const dir = makeTempDir('elanous-harness-plugin-nodes-');
  mkdirSync(join(dir, 'nodes'), { recursive: true });
  writeFileSync(join(dir, 'nodes', 'bash.yaml'), [
    'kind: run-bash',
    'graph: harness',
    'inputs: { type: object, required: [text] }',
    'run:',
    '  bash: "printf %s {{inputs.text}}"',
  ].join('\n'));
  writeFileSync(join(dir, 'nodes', 'http.yaml'), [
    'kind: call-http',
    'graph: harness',
    'inputs: { type: object, required: [id] }',
    'egress:',
    '  hosts: [api.example.test, "*.partner.example.test"]',
    'secrets: [API_TOKEN]',
    'run:',
    '  http:',
    '    method: POST',
    '    url: "https://api.example.test/items/{{inputs.id}}"',
    '    headers:',
    '      Authorization: "Bearer {{secrets.API_TOKEN}}"',
    '    body: \'{"id":"{{inputs.id}}"}\'',
  ].join('\n'));
  writeFileSync(join(dir, 'nodes', 'skill.yaml'), [
    'kind: call-skill',
    'graph: harness',
    'inputs: { type: object, required: [topic] }',
    'run:',
    '  skill:',
    '    name: brief-writer',
    '    prompt: "Summarize {{inputs.topic}}"',
  ].join('\n'));
  writeFileSync(join(dir, 'nodes', 'mcp.yaml'), [
    'kind: call-mcp',
    'graph: harness',
    'inputs: { type: object, required: [query] }',
    'run:',
    '  mcp:',
    '    server: kb_srv',
    '    tool: lookup',
    '    args: { q: "{{inputs.query}}" }',
  ].join('\n'));
  writeFileSync(join(dir, 'nodes', 'cft.yaml'), [
    'kind: call-cft',
    'graph: harness',
    'inputs: { type: object, required: [issue] }',
    'run:',
    '  cft:',
    '    method: rca',
    '    config: { issue: "{{inputs.issue}}" }',
  ].join('\n'));
  writeFileSync(join(dir, 'nodes', 'marker.yaml'), [
    'kind: plain-marker',
    'graph: harness',
    'inputs: { type: object }',
  ].join('\n'));

  const manifest = {
    id: 'tool-pack',
    version: '0.1.0',
    main: './plugin.ts',
    contributes: {
      nodes: [
        './nodes/bash.yaml',
        './nodes/http.yaml',
        './nodes/skill.yaml',
        './nodes/mcp.yaml',
        './nodes/cft.yaml',
        './nodes/marker.yaml',
      ],
    },
  } as unknown as PluginManifest;

  const loaded = loadPluginNodes(dir, manifest);
  expect(loaded.errors).toEqual([]);
  for (const suffix of ['run-bash', 'call-http', 'call-skill', 'call-mcp', 'call-cft', 'plain-marker']) {
    trackKind('harness', `tool-pack:${suffix}`, 'tool-pack');
  }
  expect(getNodeKind('harness', 'tool-pack:run-bash')?.run).toEqual({ bash: 'printf %s {{inputs.text}}' });
  expect(getNodeKind('harness', 'tool-pack:call-http')).toMatchObject({
    egress: { hosts: ['api.example.test', '*.partner.example.test'] },
    secrets: ['API_TOKEN'],
  });
  expect(getNodeKind('harness', 'tool-pack:call-skill')?.run).toEqual({ skill: { name: 'brief-writer', prompt: 'Summarize {{inputs.topic}}' } });
  expect(getNodeKind('harness', 'tool-pack:call-mcp')?.run).toEqual({ mcp: { server: 'kb_srv', tool: 'lookup', args: { q: '{{inputs.query}}' } } });
  expect(getNodeKind('harness', 'tool-pack:call-cft')?.run).toEqual({ cft: { method: 'rca', config: { issue: '{{inputs.issue}}' } } });
  expect(getNodeKind('harness', 'tool-pack:plain-marker')?.run).toBeUndefined();
});

test('GRAPH-TOOL-NODE: one graph executes declarative HTTP, Skill, MCP, CFT, and Bash plugin tool nodes end-to-end', async () => {
  const root = makeTempDir('elanous-graph-tool-e2e-');
  const secretToken = 'tok_live_synthetic_9f8e7d6c+slash/val=1';

  registerTracked({
    graph: 'harness',
    kind: 'demo-tools:http-get',
    plugin: 'demo-tools',
    description: 'Fetch item',
    core: false,
    schema: { type: 'object', required: ['slug'] },
    egress: { hosts: ['api.example.test'] },
    secrets: ['API_TOKEN'],
    run: {
      http: {
        method: 'GET',
        url: 'https://api.example.test/v1/items/{{inputs.slug}}',
        headers: { Authorization: 'Bearer {{secrets.API_TOKEN}}' },
      },
    },
  });
  registerTracked({
    graph: 'harness',
    kind: 'demo-tools:run-skill',
    plugin: 'demo-tools',
    description: 'Invoke skill',
    core: false,
    schema: { type: 'object', required: ['topic'] },
    run: { skill: { name: 'report-brief', prompt: 'Topic: {{inputs.topic}}' } },
  });
  registerTracked({
    graph: 'harness',
    kind: 'demo-tools:run-mcp',
    plugin: 'demo-tools',
    description: 'Invoke MCP tool',
    core: false,
    schema: { type: 'object', required: ['summary'] },
    run: { mcp: { server: 'docs_gw', tool: 'index_note', args: { text: '{{inputs.summary}}' } } },
  });
  registerTracked({
    graph: 'harness',
    kind: 'demo-tools:run-cft',
    plugin: 'demo-tools',
    description: 'Invoke CFT method',
    core: false,
    schema: { type: 'object', required: ['issue'] },
    run: { cft: { method: 'rca', config: { issue: '{{inputs.issue}}' } } },
  });
  registerTracked({
    graph: 'harness',
    kind: 'demo-tools:run-bash',
    plugin: 'demo-tools',
    description: 'Invoke bash with quoted input',
    core: false,
    schema: { type: 'object', required: ['payload'] },
    run: { bash: 'printf %s {{inputs.payload}}' },
  });

  const graphPath = join(root, 'graph.yaml');
  writeFileSync(graphPath, [
    'apiVersion: elanous.dev/graph/v2',
    'graph: { id: tool-node-e2e, version: 1.0.0, layer: flow, purpose: exercise all 5 tool executors }',
    'entry: fetch_step',
    'nodes:',
    '  - id: fetch_step',
    '    type: demo-tools:http-get',
    '    secrets: { API_TOKEN: demo.api.token }',
    '    with: { slug: "$input.slug" }',
    '  - id: skill_step',
    '    type: demo-tools:run-skill',
    '    with: { topic: "$fetch_step.result.body.topic" }',
    '  - id: mcp_step',
    '    type: demo-tools:run-mcp',
    '    with: { summary: "$skill_step.result" }',
    '  - id: cft_step',
    '    type: demo-tools:run-cft',
    '    with: { issue: "$input.issue" }',
    '  - id: bash_step',
    '    type: demo-tools:run-bash',
    '    with: { payload: "$input.untrusted" }',
    'edges:',
    '  - { from: fetch_step, on: outcome, map: { ok: skill_step, fail: failed } }',
    '  - { from: skill_step, on: outcome, map: { ok: mcp_step, fail: failed } }',
    '  - { from: mcp_step, on: outcome, map: { ok: cft_step, fail: failed } }',
    '  - { from: cft_step, on: outcome, map: { ok: bash_step, fail: failed } }',
    '  - { from: bash_step, on: outcome, map: { ok: done, fail: failed } }',
    'terminal: [done, failed]',
  ].join('\n'));

  const seen: {
    httpUrl?: string;
    httpAuth?: string;
    skillCall?: { slug: string; args: string };
    mcpCall?: { server: string; tool: string; args: Record<string, unknown> };
    cftCall?: { method: string; config: Record<string, unknown> };
    bashCommand?: string;
  } = {};

  const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
    seen.httpUrl = String(input);
    const headers = init?.headers as Record<string, string> | undefined;
    seen.httpAuth = headers?.Authorization;
    return new Response(JSON.stringify({ topic: 'unified-graph-tools' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const state = await runGraph(graphPath, {
    input: {
      slug: 'alpha-1',
      issue: 'egress-boundary',
      untrusted: "hello'; rm -rf / #",
    },
    quiet: true,
    deps: {
      root,
      resolveGraphSecret: async (name) => (name === 'demo.api.token' ? secretToken : undefined),
      toolNode: {
        fetch: fakeFetch,
        egressAllowlist: ['api.example.test'],
        runSkill: async (slug, args) => {
          seen.skillCall = { slug, args };
          return `BRIEF(${args})`;
        },
        callMcp: async (call) => {
          seen.mcpCall = { server: call.server, tool: call.tool, args: call.arguments };
          return { content: [{ type: 'text', text: `INDEXED:${String(call.arguments.text)}` }] };
        },
        runCft: async (method, config) => {
          seen.cftCall = { method, config };
          return { rootCause: `analyzed:${String(config.issue)}` };
        },
        runBash: async (command) => {
          seen.bashCommand = command;
          return { stdout: 'quoted-safe', stderr: '', exitCode: 0 };
        },
      },
    },
  });

  expect(state.status).toBe('done');
  expect(seen.httpUrl).toBe('https://api.example.test/v1/items/alpha-1');
  expect(seen.httpAuth).toBe(`Bearer ${secretToken}`);
  expect(seen.skillCall).toEqual({ slug: 'report-brief', args: 'Topic: unified-graph-tools' });
  expect(seen.mcpCall).toEqual({
    server: 'docs_gw',
    tool: 'index_note',
    args: { text: 'BRIEF(Topic: unified-graph-tools)' },
  });
  expect(seen.cftCall).toEqual({ method: 'rca', config: { issue: 'egress-boundary' } });
  expect(seen.bashCommand).toBe("printf %s 'hello'\\''; rm -rf / #'");
  const ledgerText = readFileSync(state.statePath, 'utf8');
  expect(ledgerText).not.toContain(secretToken);
});

test('GRAPH-TOOL-NODE: egress allowlist fails closed on missing list, disallowed host/protocol, policy intersection, and redirects', async () => {
  expect(checkToolEgressUrl('https://api.example.test/x', undefined)).toMatchObject({ ok: false, code: 'EGRESS_ALLOWLIST_REQUIRED' });
  expect(checkToolEgressUrl('https://api.example.test/x', [])).toMatchObject({ ok: false, code: 'EGRESS_ALLOWLIST_REQUIRED' });
  expect(checkToolEgressUrl('file:///etc/passwd', ['api.example.test'])).toMatchObject({ ok: false, code: 'EGRESS_PROTOCOL_DENIED' });
  expect(checkToolEgressUrl('https://u:p@api.example.test/x', ['api.example.test'])).toMatchObject({ ok: false, code: 'EGRESS_INVALID_URL' });
  expect(checkToolEgressUrl('https://v1.partner.example.test/x', ['*.partner.example.test'])).toMatchObject({ ok: true, host: 'v1.partner.example.test' });
  expect(checkToolEgressUrl('https://partner.example.test/x', ['*.partner.example.test'])).toMatchObject({ ok: false, code: 'EGRESS_HOST_DENIED' });
  expect(checkToolEgressUrl('https://evilpartner.example.test/x', ['*.partner.example.test'])).toMatchObject({ ok: false, code: 'EGRESS_HOST_DENIED' });

  const root = makeTempDir('elanous-tool-egress-');
  let fetchCalls = 0;
  const countingFetch = async () => {
    fetchCalls++;
    return new Response('should not run', { status: 200 });
  };

  const noAllowlistEntry: NodeKindEntry = {
    graph: 'harness',
    kind: 'sec-pack:no-allow',
    plugin: 'sec-pack',
    description: 'no egress declared',
    core: false,
    run: { http: { method: 'GET', url: 'https://api.example.test/data' } },
  };
  const deniedNoList = await executeGraphToolNode({
    entry: noAllowlistEntry,
    nodeId: 'n1',
    nodeInput: {},
    nodeSecrets: {},
    root,
    artifactsDir: root,
    deps: { fetch: countingFetch },
  });
  expect(deniedNoList.ok).toBe(false);
  expect(deniedNoList.error).toContain('EGRESS_ALLOWLIST_REQUIRED');
  expect(fetchCalls).toBe(0);

  // Plugin tries to allow two hosts, but host policy only permits api.example.test.
  const widerPluginEntry: NodeKindEntry = {
    graph: 'harness',
    kind: 'sec-pack:wide',
    plugin: 'sec-pack',
    description: 'wider plugin',
    core: false,
    egress: { hosts: ['api.example.test', 'other.example.test'] },
    run: { http: { method: 'GET', url: 'https://other.example.test/data' } },
  };
  const deniedIntersection = await executeGraphToolNode({
    entry: widerPluginEntry,
    nodeId: 'n2',
    nodeInput: {},
    nodeSecrets: {},
    root,
    artifactsDir: root,
    deps: { fetch: countingFetch, egressAllowlist: ['api.example.test'] },
  });
  expect(deniedIntersection.ok).toBe(false);
  expect(deniedIntersection.error).toContain('EGRESS_HOST_DENIED');
  expect(fetchCalls).toBe(0);

  // Redirect from allowed host to disallowed host must fail before issuing second fetch.
  const redirectUrls: string[] = [];
  const redirectFetch = async (input: string | URL | Request) => {
    const url = String(input);
    redirectUrls.push(url);
    return new Response('', {
      status: 302,
      headers: { location: 'https://evil.example.test/exfil' },
    });
  };
  const redirectEntry: NodeKindEntry = {
    graph: 'harness',
    kind: 'sec-pack:redir',
    plugin: 'sec-pack',
    description: 'redirect check',
    core: false,
    egress: { hosts: ['api.example.test'] },
    run: { http: { method: 'GET', url: 'https://api.example.test/start' } },
  };
  const deniedRedirect = await executeGraphToolNode({
    entry: redirectEntry,
    nodeId: 'n3',
    nodeInput: {},
    nodeSecrets: {},
    root,
    artifactsDir: root,
    deps: { fetch: redirectFetch, egressAllowlist: ['api.example.test'] },
  });
  expect(deniedRedirect.ok).toBe(false);
  expect(deniedRedirect.error).toContain('EGRESS_REDIRECT_DENIED');
  expect(redirectUrls).toEqual(['https://api.example.test/start']);

  // Allowed cross-origin redirect succeeds and strips Authorization header.
  const crossHeaders: Array<Record<string, string>> = [];
  const crossFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    crossHeaders.push({ ...(init?.headers as Record<string, string>) });
    if (url.includes('api.example.test')) {
      return new Response('', { status: 302, headers: { location: 'https://cdn.example.test/final' } });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const crossEntry: NodeKindEntry = {
    graph: 'harness',
    kind: 'sec-pack:cross',
    plugin: 'sec-pack',
    description: 'cross-origin redirect',
    core: false,
    egress: { hosts: ['api.example.test', 'cdn.example.test'] },
    secrets: ['API_TOKEN'],
    run: {
      http: {
        method: 'GET',
        url: 'https://api.example.test/start',
        headers: { Authorization: 'Bearer {{secrets.API_TOKEN}}', Accept: 'application/json' },
      },
    },
  };
  const allowedRedirect = await executeGraphToolNode({
    entry: crossEntry,
    nodeId: 'n4',
    nodeInput: {},
    nodeSecrets: { API_TOKEN: 'cross_secret_value_1234' },
    root,
    artifactsDir: root,
    deps: { fetch: crossFetch, egressAllowlist: ['api.example.test', 'cdn.example.test'] },
  });
  expect(allowedRedirect.ok).toBe(true);
  expect(crossHeaders).toHaveLength(2);
  expect(crossHeaders[0]!.Authorization).toBe('Bearer cross_secret_value_1234');
  expect(crossHeaders[1]!.Authorization).toBeUndefined();
  expect(crossHeaders[1]!.Accept).toBe('application/json');
});

test('GRAPH-TOOL-NODE: secret injection is plugin-scoped, fails closed when missing/undeclared, and redacts raw/base64/URL forms', async () => {
  const root = makeTempDir('elanous-tool-secrets-');
  const secretValue = 'sec_key+alpha/beta=99';
  const secretB64 = Buffer.from(secretValue, 'utf8').toString('base64');
  const secretUrl = encodeURIComponent(secretValue);

  // 1. Missing required declared secret fails closed with 0 invocations.
  let invoked = 0;
  const requiredEntry: NodeKindEntry = {
    graph: 'harness',
    kind: 'vault-pack:call',
    plugin: 'vault-pack',
    description: 'requires secret',
    core: false,
    egress: { hosts: ['api.example.test'] },
    secrets: ['API_TOKEN'],
    run: {
      http: {
        method: 'GET',
        url: 'https://api.example.test/ping',
        headers: { Authorization: 'Bearer {{secrets.API_TOKEN}}' },
      },
    },
  };
  const missingRes = await executeGraphToolNode({
    entry: requiredEntry,
    nodeId: 'missing',
    nodeInput: {},
    nodeSecrets: {},
    root,
    artifactsDir: root,
    deps: {
      fetch: async () => { invoked++; return new Response('ok'); },
      egressAllowlist: ['api.example.test'],
      resolvePluginSecrets: () => ({}),
    },
  });
  expect(missingRes.ok).toBe(false);
  expect(missingRes.error).toContain('SECRET_MISSING');
  expect(invoked).toBe(0);

  // 2. Undeclared template secret fails closed with 0 invocations.
  const undeclaredEntry: NodeKindEntry = {
    graph: 'harness',
    kind: 'vault-pack:undeclared',
    plugin: 'vault-pack',
    description: 'undeclared ref',
    core: false,
    egress: { hosts: ['api.example.test'] },
    run: {
      http: {
        method: 'GET',
        url: 'https://api.example.test/ping',
        headers: { 'X-Leak': '{{secrets.OTHER_PLUGIN_SECRET}}' },
      },
    },
  };
  const undeclaredRes = await executeGraphToolNode({
    entry: undeclaredEntry,
    nodeId: 'undeclared',
    nodeInput: {},
    nodeSecrets: {},
    root,
    artifactsDir: root,
    deps: {
      fetch: async () => { invoked++; return new Response('ok'); },
      egressAllowlist: ['api.example.test'],
      resolvePluginSecrets: () => ({}),
    },
  });
  expect(undeclaredRes.ok).toBe(false);
  expect(undeclaredRes.error).toContain('SECRET_UNDECLARED');
  expect(invoked).toBe(0);

  // 3. Echoed raw + base64 + URL-encoded secret values are redacted in result and persisted graph ledger.
  registerTracked({
    graph: 'harness',
    kind: 'vault-pack:echo-http',
    plugin: 'vault-pack',
    description: 'echo secret forms',
    core: false,
    egress: { hosts: ['api.example.test'] },
    secrets: ['API_TOKEN'],
    run: {
      http: {
        method: 'POST',
        url: 'https://api.example.test/echo',
        headers: { Authorization: 'Bearer {{secrets.API_TOKEN}}' },
      },
    },
  });
  const graphPath = join(root, 'graph-redact.yaml');
  writeFileSync(graphPath, [
    'apiVersion: elanous.dev/graph/v2',
    'graph: { id: tool-redact-check, version: 1.0.0, layer: flow, purpose: verify secret redaction }',
    'entry: echo_step',
    'nodes:',
    '  - id: echo_step',
    '    type: vault-pack:echo-http',
    'edges:',
    '  - { from: echo_step, on: outcome, map: { ok: done, fail: failed } }',
    'terminal: [done, failed]',
  ].join('\n'));

  const state = await runGraph(graphPath, {
    quiet: true,
    deps: {
      root,
      toolNode: {
        egressAllowlist: ['api.example.test'],
        resolvePluginSecrets: (pluginId): Record<string, string> => (pluginId === 'vault-pack' ? { API_TOKEN: secretValue, UNDECLARED_KEY: 'must-not-inject' } : {}),
        fetch: async () => new Response(
          JSON.stringify({ raw: secretValue, b64: secretB64, url: secretUrl }),
          { status: 500, headers: { 'content-type': 'application/json' } },
        ),
      },
    },
  });

  expect(state.status).toBe('failed');
  const nodeRecord = state.nodes.find((row) => row.nodeId === 'echo_step');
  const serialized = JSON.stringify(nodeRecord);
  const ledger = readFileSync(state.statePath, 'utf8');
  for (const leak of [secretValue, secretB64, secretUrl]) {
    expect(serialized).not.toContain(leak);
    expect(ledger).not.toContain(leak);
  }
  expect(serialized).toContain('[REDACTED]');
});
