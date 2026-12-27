import { expect, test } from 'bun:test';
import { debug, type DebugEvent } from '../../debug/log.js';

import { authorGraph } from './author.js';

test('attachment summaries and retry reasons are separated by real newlines', async () => {
  const prompts: string[] = [];
  await authorGraph({ request: 'Make a graph', attachments: [{ kind: 'file-summary', text: 'summary' }] }, {
    // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
    maxAttempts: 1, existingIds: () => new Set<string>(),
    callLLM: async prompt => { prompts.push(prompt); return '[invalid'; },
  });
  expect(prompts[0]).toContain('file-summary:\nsummary');
  // The save refuses a graph that sends something out without a person: the first request says so, not only the second.
  expect(prompts[0]).toMatch(/person approves before anything leaves/u);
  expect(prompts[1]).toContain('Fix these validation failures:\nschema:');
});

test('invalid YAML is retried once with reasons and never applicable', async () => {
  const prompts: string[] = [];
  const result = await authorGraph({ request: 'Make a graph' }, {
    // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
    maxAttempts: 1,
    existingIds: () => new Set<string>(),
    callLLM: async prompt => { prompts.push(prompt); return '```yaml\n[invalid\n```'; },
  });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain(result.reasons[0]);
  expect(result.applicable).toBe(false);
  // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
  expect(result.reasons.length).toBeGreaterThan(0);
});

import { Command } from 'commander';
import { registerGraphCommands } from '../../graph-runner/graph-cli.js';
import { HARNESS_EXAMPLE, generateGraphFromPrompt } from '../../graph-wizard/generate.js';
import { handleGraphAuthorPost } from '../../nexus/api/graph-author-handler.js';
import { checkScope } from './scope-lock.js';
import { canvasGraph } from '../../ux-sim/sim-world/graph/canvas-chat-author.js';

// 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
const deps = { callLLM: async () => canvasGraph, existingIds: () => new Set<string>(), maxAttempts: 1 };

test('author reports and scope-locks top-level entry and graph metadata changes', async () => {
  for (const [candidate, key] of [
    [canvasGraph.replace('entry: fetch', 'entry: summarize'), 'top:entry'],
    [canvasGraph.replace('purpose: Telegram links to Slack', 'purpose: Summarize links'), 'top:graph'],
  ]) {
    const result = await authorGraph({ request: 'edit', currentYaml: canvasGraph, scope: { nodeIds: ['fetch', 'summarize', 'route'] } },
      { ...deps, callLLM: async () => candidate });
    expect(result.checks.schema.pass).toBe(true);
    expect(result.diff).toEqual({ added: [], removed: [], changed: [key] });
    expect(result.checks.scope).toEqual({ pass: false, reason: '범위 밖 변경 1건' });
    expect(result.applicable).toBe(false);
  }
}, 30_000); // 측정 한도: 다섯 검사 ⊕ dry-run 낮춤 — 부하 걸린 원격 게이트(aws2)에서 6.2s 측정(12-12 pregate 45371-415f2338)

test('scope locks outside elements, metadata and boundary exit', () => {
  const selected = ['fetch', 'summarize', 'route'];
  // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
  expect(checkScope(canvasGraph, canvasGraph.replace('id: notify, type: gate', 'id: notify, type: gate, max_visits: 2'), selected))
    .toEqual({ pass: false, outOfScope: 1, reasons: ['범위 밖 변경 1건', 'node:notify'] });
  expect(checkScope(canvasGraph, canvasGraph.replace('ok: notify', 'done: notify'), selected)).toEqual({ pass: false, outOfScope: 2,
    reasons: ['범위 밖 변경 2건', '경계 출구 이름은 유지한다 — 바꾸려면 범위를 넓히세요 (widen the scope)', 'edge:route:done:notify', 'edge:route:ok:notify'] });
  expect(checkScope(canvasGraph, canvasGraph.replace('ok: notify', 'ok: notify, "x:fetch": notify'), selected).pass).toBe(false);
  expect(checkScope(canvasGraph, canvasGraph.replace('entry: fetch', 'entry: notify'), selected).pass).toBe(false);
  expect(checkScope(canvasGraph, canvasGraph.replace('ok: notify', 'done: notify'), [...selected, 'notify']).pass).toBe(true);
});

test('a declared cap above the flow default cannot be applied', async () => {
  const yaml = canvasGraph.replace('entry: fetch', 'cap: L3\nentry: fetch');
  const result = await authorGraph({ request: 'cap' }, { ...deps, callLLM: async () => yaml });
  expect(result.checks.cap.pass).toBe(false);
  expect(result.applicable).toBe(false);
});

test('CLI and HTTP author use the same result shape and values', async () => {
  const response = await handleGraphAuthorPost(new Request('file:///v1/graphs/author', { method: 'POST', body: JSON.stringify({ request: 'summarize' }) }), deps);
  expect(response.status).toBe(200);
  const expected = await response.json();
  let output = '';
  const previous = process.stdout.write;
  process.stdout.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
    output += String(chunk);
    const done = typeof encoding === 'function' ? encoding : callback;
    if (typeof done === 'function') done();
    return true;
  }) as typeof process.stdout.write;
  try {
    const cli = new Command();
    registerGraphCommands(cli, { wizard: deps });
    await cli.parseAsync(['node', 'test', 'graph', 'author', 'summarize', '--json']);
  } finally { process.stdout.write = previous; }
  expect(JSON.parse(output)).toEqual(expected);
});

test('wizard compatibility retains the complete existing result', async () => {
  // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
  const wizardDeps = { callLLM: async () => `SLUG: digest\nSUMMARY: summary\n\`\`\`yaml\n${HARNESS_EXAMPLE}\n\`\`\``, existingIds: () => new Set<string>(), maxAttempts: 1 };
  const old = await generateGraphFromPrompt({ prompt: 'summarize' }, wizardDeps);
  const actual = await authorGraph({ legacyWizard: true, prompt: 'summarize' }, wizardDeps);
  expect(actual).toEqual(old);
}, 30_000); // 측정 한도: 같은 이유 — aws2 6.6s 측정(12-12)

test('scope locks empty policy sections, terminal changes and duplicate nodes', () => {
  const nodes = ['fetch', 'summarize', 'route'];
  expect(checkScope(canvasGraph, canvasGraph.replace('entry: fetch', 'policy: {}\nentry: fetch'), nodes).pass).toBe(false);
  expect(checkScope(canvasGraph, canvasGraph.replace('terminal: [done]', 'terminal: [done, failed]'), nodes).pass).toBe(false);
  expect(checkScope(canvasGraph, canvasGraph.replace('  - { id: notify, type: gate }', '  - { id: notify, type: gate }\n  - { id: notify, type: gate }'), nodes).pass).toBe(false);
});

import { routeRequest } from '../../nexus/api/http-server.js';
import { createNexusState } from '../../nexus/state/state.js';
import { TabRegistry } from '../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../nexus/api/event-bus.js';
import { createDevProxyRuntimeRef } from '../../nexus/api/admin-dev-proxy.js';

test('HTTP author route requires the owner and serves the production author', async () => {
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const bus = new NexusEventBus();
  state.bus = bus;
  const options = { state, registry: new TabRegistry(state), eventBus: bus,
    metaApi: { bearerToken: 'owner-secret', noAuth: false }, graphWizard: deps };
  const request = (auth: boolean) => routeRequest(new Request('file:///v1/graphs/author', {
    method: 'POST', headers: auth ? { authorization: 'Bearer owner-secret', 'sec-fetch-site': 'cross-site' } : { 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify({ request: 'summarize' }),
  }), options, { requestIP: () => ({ address: '' }) } as never, null, createDevProxyRuntimeRef());
  expect((await request(false))?.status).toBe(401);
  const response = await request(true);
  expect(response?.status).toBe(200);
  expect(await response!.json()).toEqual(await authorGraph({ request: 'summarize' }, deps));
});

test('HTTP input cannot select the legacy wizard compatibility path', async () => {
  const response = await handleGraphAuthorPost(new Request('file:///v1/graphs/author', {
    method: 'POST', body: JSON.stringify({ request: 'summarize', legacyWizard: true, prompt: 'ignored' }),
  }), deps);
  expect(await response.json()).toEqual(await authorGraph({ request: 'summarize' }, deps));
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('CLI forwards the current graph, scope and repeated attachment summaries', async () => {
  const root = join(process.cwd(), '.elanous-test');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'author-cli-'));
  const prompts: string[] = [];
  const localDeps = { ...deps, callLLM: async (prompt: string) => { prompts.push(prompt); return canvasGraph; } };
  const graph = join(dir, 'graph.yaml'), image = join(dir, 'image.txt'), file = join(dir, 'file.txt');
  writeFileSync(graph, canvasGraph); writeFileSync(image, 'image content'); writeFileSync(file, 'file content');
  let output = '';
  const previous = process.stdout.write;
  process.stdout.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
    output += String(chunk);
    const done = typeof encoding === 'function' ? encoding : callback;
    if (typeof done === 'function') done();
    return true;
  }) as typeof process.stdout.write;
  try {
    const cli = new Command();
    registerGraphCommands(cli, { wizard: localDeps });
    await cli.parseAsync(['node', 'test', 'graph', 'author', 'edit', '--from', graph, '--scope', 'fetch,summarize,route', '--attach', `image-summary=${image}`, '--attach', `file-summary=${file}`, '--json']);
  } finally { process.stdout.write = previous; rmSync(dir, { recursive: true, force: true }); }
  expect(JSON.parse(output).applicable).toBe(true);
  expect(prompts).toHaveLength(1);
  for (const expected of [canvasGraph, 'fetch, summarize, route', 'image content', 'file content']) expect(prompts[0]).toContain(expected);
});

test('CLI wizard retains existing result fields and values', async () => {
  // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
  const wizard = { callLLM: async () => `SLUG: digest\nSUMMARY: summary\n\`\`\`yaml\n${HARNESS_EXAMPLE}\n\`\`\``, existingIds: () => new Set<string>(), maxAttempts: 1 };
  const expected = await generateGraphFromPrompt({ prompt: 'summarize', kind: 'harness' }, wizard);
  let output = '';
  const previous = process.stdout.write;
  process.stdout.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
    output += String(chunk);
    const done = typeof encoding === 'function' ? encoding : callback;
    if (typeof done === 'function') done();
    return true;
  }) as typeof process.stdout.write;
  try {
    const cli = new Command(); registerGraphCommands(cli, { wizard });
    await cli.parseAsync(['node', 'test', 'graph', 'wizard', 'summarize', '--json']);
  } finally { process.stdout.write = previous; }
  const { ms, ...actual } = JSON.parse(output);
  expect(typeof ms).toBe('number');
  expect(actual).toEqual(expected);
});

test('one retry can repair an invalid draft and receives the failure reason', async () => {
  const prompts: string[] = [];
  const result = await authorGraph({ request: 'create' }, { ...deps, callLLM: async prompt => {
    prompts.push(prompt);
    return prompts.length === 1 ? '[invalid' : canvasGraph;
  } });
  expect(result.applicable).toBe(true);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('schema:');
  expect(Object.values(result.checks).every(check => check.pass)).toBe(true);
});

test('diff reports node, edge and policy key changes', async () => {
  const base = canvasGraph.replace('entry: fetch', 'policy: { old: 1, shared: 1 }\nentry: fetch');
  // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
  const updated = base.replace('id: notify, type: gate', 'id: notify, type: gate, max_visits: 2')
    .replace('policy: { old: 1, shared: 1 }', 'policy: { new: 2, shared: 2 }');
  const result = await authorGraph({ request: 'edit', currentYaml: base }, { ...deps, callLLM: async () => updated });
  expect(result.diff.changed).toContain('node:notify');
  expect(result.diff.changed).toContain('policy:shared');
  expect(result.diff.added).toContain('policy:new');
  expect(result.diff.removed).toContain('policy:old');
  const changedEdge = checkScope(canvasGraph, canvasGraph.replace('ok: notify', 'ok: fetch'), ['fetch', 'summarize', 'route']);
  expect(changedEdge.pass).toBe(false);
});

test('parent cap and node declarations constrain the author result', async () => {
  const base = canvasGraph.replace('entry: fetch', 'cap: L1\nentry: fetch');
  const candidate = base.replace('cap: L1', 'cap: L2');
  const parent = await authorGraph({ request: 'increase', currentYaml: base }, { ...deps, callLLM: async () => candidate });
  expect(parent.checks.cap.pass).toBe(false);
  const node = canvasGraph.replace('id: route, type: gate', 'id: route, type: gate, cap: L3');
  const child = await authorGraph({ request: 'increase' }, { ...deps, callLLM: async () => node });
  expect(child.checks.cap.pass).toBe(false);
});

test('failure-reason lint rejects a gate routing to failed without a reason', async () => {
  const yaml = canvasGraph.replace('terminal: [done]', 'terminal: [done, failed]')
    .replace('map: { ok: notify }', 'map: { ok: failed }');
  const result = await authorGraph({ request: 'route failure' }, { ...deps, callLLM: async () => yaml });
  expect(result.checks.lint.pass).toBe(false);
  expect(result.checks.lint.reason).toContain('nothing in it can record why');
  expect(result.applicable).toBe(false);
});

test('an outside edge without a target is counted and cannot be applied', async () => {
  const candidate = `${canvasGraph}  - { from: notify }\n`;
  const scope = ['fetch', 'summarize', 'route'];
  expect(checkScope(canvasGraph, candidate, scope)).toEqual({ pass: false, outOfScope: 1, reasons: ['범위 밖 변경 1건', 'edge:notify:<targetless>'] });
  const result = await authorGraph({ request: 'edit', currentYaml: canvasGraph, scope: { nodeIds: scope } },
    { ...deps, callLLM: async () => candidate });
  expect(result.checks.scope).toEqual({ pass: false, reason: '범위 밖 변경 1건' });
  expect(result.applicable).toBe(false);
});

import { decisionWithDefaultEdge, readFixture } from './scenarios.js';
import { scopeChip } from './scope-lock.js';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

test('U1: Telegram-to-Slack authoring asks for a human door on retry', async () => {
  const fixture = readFixture('telegram-link-to-slack.yaml');
  const unguarded = parseYaml(fixture);
  unguarded.nodes = unguarded.nodes.filter((node: { id: string }) => node.id !== 'approve-post');
  unguarded.edges = unguarded.edges.filter((edge: { from: string }) => edge.from !== 'approve-post');
  unguarded.edges.find((edge: { from: string }) => edge.from === 'worth-posting').map.ok = 'notify';
  const prompts: string[] = [];
  const result = await authorGraph({ request: '텔레그램 링크를 요약해서 슬랙에' },
    { ...deps, callLLM: async prompt => { prompts.push(prompt); return prompts.length === 1 ? stringifyYaml(unguarded) : fixture; } });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('node notify: notify requires human approval');
  expect(prompts[0]).toContain('텔레그램 링크를 요약해서 슬랙에');
  expect(result.applicable).toBe(true);
  expect(Object.values(result.checks).every(check => check.pass)).toBe(true);
  const doc = parseYaml(result.draftYaml);
  expect(doc.loop.trigger.events.some((event: string) => event.startsWith('telegram.'))).toBe(true);
  expect(decisionWithDefaultEdge(doc)).toBeUndefined();
  // The link is summarized and that summary — not the raw page — is what reaches Slack.
  const byId = Object.fromEntries(doc.nodes.map((node: { id: string }) => [node.id, node]));
  expect(byId.summarize.with.prior).toBe('$fetch.result.text');
  expect(byId.notify.type).toBe('notify');
  expect(byId.notify.with.text).toBe('$summarize.result.ref');
  expect(byId.summarize.with.context.params.instruction).toBe('Summarize the linked page in three lines for Slack');
  expect(doc.edges).toContainEqual({ from: 'fetch', on: 'outcome', map: { ok: 'summarize', fail: 'failed' } });
  expect(result.diff.added).toContain('node:notify');
}, 120_000);

test('scope chip carries the YAML slice and boundary edges in both directions', () => {
  const chip = scopeChip(canvasGraph, ['summarize', 'route']);
  expect(chip.nodeIds).toEqual(['summarize', 'route']);
  expect(chip.boundaryEdges).toEqual([{ from: 'fetch', to: 'summarize' }, { from: 'route', on: 'outcome', map: { ok: 'notify' } }]);
  expect(parseYaml(chip.yaml)).toEqual({ nodes: [{ id: 'summarize', type: 'gate' }, { id: 'route', type: 'gate' }],
    edges: [{ from: 'summarize', to: 'route' }, { from: 'fetch', to: 'summarize' }, { from: 'route', on: 'outcome', map: { ok: 'notify' } }] });
  // An incoming boundary edge is outside the lock too: re-pointing it is refused.
  expect(checkScope(canvasGraph, canvasGraph.replace('{ from: fetch, to: summarize }', '{ from: fetch, to: route }'), ['summarize', 'route']).pass).toBe(false);
  expect(() => scopeChip(canvasGraph, ['missing'])).toThrow('invalid scope selection');
});

test('E1: an answer that is not v2 YAML twice → no diff, one reason line per failed check, exactly one retry', async () => {
  const prompts: string[] = [];
  const result = await authorGraph({ request: '텔레그램 링크를 요약해서 슬랙에' },
    { ...deps, callLLM: async prompt => { prompts.push(prompt); return 'Sure — I would fetch the link and post it to Slack.'; } });
  expect(prompts).toHaveLength(2);
  expect(result.applicable).toBe(false);
  expect(result.diff).toEqual({ added: [], removed: [], changed: [] });
  expect(result.reasons[0]).toStartWith('schema:');
  expect(result.reasons[0]).not.toContain('\n');
});

test('an approval graph dry-runs through its default (reject) exit instead of dead-ending', async () => {
  const result = await authorGraph({ request: '배포 승인 카드' },
    { ...deps, callLLM: async () => readFixture('app-deploy-approval.yaml') });
  expect(result.checks.dryRun).toEqual({ pass: true });
  expect(result.applicable).toBe(true);
});

import { mkdtempSync as mkdtempU1, writeFileSync as writeU1 } from 'node:fs';
import { tmpdir as tmpdirU1 } from 'node:os';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../graph-runner/capabilities.js';
import { createNotifyCapabilityProvider, NOTIFY_CHANNEL_CONTRACT } from '../../graph-runner/capability-providers/notify.js';
import { defaultProductionInProcessHandlers } from '../../graph-runner/in-process-registry.js';
import { decideGraphApproval, runGraph } from '../../graph-runner/runner.js';
import { createTaMakeHandler } from '../../graph-runner/ta-decide-make-handlers.js';

test('U1 runs: the authored «텔레그램 링크를 요약해서 슬랙에» draft, run for real with only web · LLM · Slack faked, posts the LLM summary to Slack', async () => {
  const draft = (await authorGraph({ request: '텔레그램 링크를 요약해서 슬랙에' },
    { ...deps, callLLM: async () => `\`\`\`yaml\n${readFixture('telegram-link-to-slack.yaml')}\`\`\`` })).draftYaml;
  const root = mkdtempU1(join(tmpdirU1(), 'author-u1-run-'));
  const graphPath = join(root, 'telegram-link-to-slack.yaml');
  writeU1(graphPath, draft);
  const llmPrompts: string[] = [];
  const slack: string[] = [];
  // external boundaries: the web page, the model, the Slack channel
  const fakeLlm = async (prompt: string) => { llmPrompts.push(prompt); return `SUMMARY-${llmPrompts.length}: three lines about the page`; };
  let registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), NOTIFY_CHANNEL_CONTRACT);
  registry = registerGraphCapabilityContract(registry, { id: 'extract.item@1', input: { type: 'object' }, output: { type: 'object' } });
  registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'fake-web', provides: ['extract.item@1'], tier: 'free',
    invoke: async (c: { input?: unknown }) => ({ ok: true, outcome: 'ok', result: { text: `PAGE(${String((c.input as { url?: string })?.url)})` } }) });
  registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'fake-slack', provides: ['notify.channel@1'], tier: 'free',
    invoke: createNotifyCapabilityProvider(async message => { slack.push(message.text); return true; }) });
  // the host's summary maker: instruction ⊕ the fetched page → the model
  const summaryMaker = async (req: { ask: string; params: Record<string, unknown>; prior: unknown; doneWhen: readonly string[] }) => {
    const ref = await fakeLlm(`${String(req.params.instruction)}\nrequest: ${req.ask}\npage: ${String(req.prior)}`);
    return { ok: true, ref, checks: Object.fromEntries(req.doneWhen.map(check => [check, true])) };
  };
  const options = { quiet: true,
    input: { text: '이 링크 요약해서 슬랙에 https://example.test/post', url: 'https://example.test/post' },
    deps: { root, capabilityProviders: registry, inProcessHandlers: { ...defaultProductionInProcessHandlers(), 'ta-make': createTaMakeHandler({ makers: { summary: summaryMaker } }) } } };
  const pending = await runGraph(graphPath, { ...options, runId: 'u1-run' });
  expect(pending.status).toBe('awaiting-approval');
  expect(slack).toHaveLength(0);
  decideGraphApproval(pending.graphId, pending.runId, 'approved', 'test', root);
  const state = await runGraph(graphPath, { ...options, resumeRunId: pending.runId });
  expect(state.status).toBe('done');
  expect(state.path).toEqual(['fetch', 'summarize', 'worth-posting', 'approve-post', 'notify', 'done']);
  expect(llmPrompts).toHaveLength(1);
  expect(llmPrompts[0]).toContain('Summarize the linked page in three lines for Slack');
  expect(llmPrompts[0]).toContain('PAGE(https://example.test/post)');
  expect(slack).toEqual(['SUMMARY-1: three lines about the page']);
}, 120_000);

test('canvas author emits one outcome without logging the request body', async () => {
  const rows: DebugEvent[] = [];
  const off = debug.registerSink({ name: 'canvas-author-test', emit: row => rows.push(row) });
  try {
    await authorGraph({ request: 'private prompt' }, { ...deps, callLLM: async () => '[invalid' });
    const events = rows.filter(row => row.category === 'canvas.author');
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({ input: 'text', accepted: false });
    expect(JSON.stringify(events)).not.toContain('private prompt');
  } finally { off(); }
});

test('PROMISE-KEPT-WEAVE-FORMATION-FROM-PURPOSE: rejects fleet for one-Elan purpose and missing explanation, allows solo and user edits', async () => {
  const mkDoc = (purpose: string, nodes: string, edges: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: formation-test, version: 1.0.0, layer: flow, purpose: '${purpose}' }
entry: start
nodes:
${nodes}
  - { id: done, type: gate }
  - { id: failed, type: gate }
edges:
${edges}
terminal: [done, failed]
`;
  const soloOk = mkDoc(
    'solo because one Elan can summarize a document',
    `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'summary failed' }`,
    `  - { from: start, on: outcome, map: { ok: done, fail: failed } }`,
  );
  const fleet = mkDoc(
    'captain-led fleet for coordinated delegation',
    `  - { id: start, type: agent, title: captain, account: llm-main, costUsd: 0.02, why: 'c failed' }\n  - { id: w1, type: agent, account: llm-main, costUsd: 0.01, why: 'w1 failed' }\n  - { id: w2, type: agent, account: llm-main, costUsd: 0.01, why: 'w2 failed' }`,
    `  - { from: start, on: outcome, map: { ok: w1, fail: failed } }\n  - { from: w1, on: outcome, map: { ok: w2, fail: failed } }\n  - { from: w2, on: outcome, map: { ok: done, fail: failed } }`,
  );
  const noWhy = mkDoc(
    'Summarize a document',
    `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'summary failed' }`,
    `  - { from: start, on: outcome, map: { ok: done, fail: failed } }`,
  );

  expect((await authorGraph({ request: 'Summarize a document' }, { ...deps, callLLM: async () => fleet })).applicable).toBe(false);
  expect((await authorGraph({ request: 'Summarize a document' }, { ...deps, callLLM: async () => noWhy })).applicable).toBe(false);
  expect((await authorGraph({ request: 'Summarize a document' }, { ...deps, callLLM: async () => soloOk })).applicable).toBe(true);
  expect((await authorGraph({ request: 'Draft and polish in sequential handoffs' }, { ...deps, callLLM: async () => fleet })).applicable).toBe(false);
  expect((await authorGraph({ request: 'Change to fleet', currentYaml: soloOk }, { ...deps, callLLM: async () => fleet })).applicable).toBe(true);
});
