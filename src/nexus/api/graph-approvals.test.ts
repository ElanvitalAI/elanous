import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { NexusEventBus } from './event-bus.js';
import { routeRequest } from './http-server.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import type { DecisionEntry } from '../../decisions/decision-ledger.js';
import { decideGraphApproval, runGraph } from '../../graph-runner/runner.js';
import { recipesFor } from '../../graph-runner/runner/handler-call.js';
import { createGraphDecisionRing, handleGraphApprovals } from './graph-approvals.js';

test('approval implementation types remain private to the handler module', () => {
  const source = readFileSync(new URL('./graph-approvals.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/export\s+interface\s+(?:GraphApprovalItem|GraphApprovalsDeps)\b/);
});

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const INPUT_SHA256 = 'f08694eca6870c7c40c4944026b8e76ff441c127f80d885a776131f70f760da4';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'graph-approvals-'));
  roots.push(root);
  const dir = join(root, 'graph-runs', 'release-loop');
  mkdirSync(dir, { recursive: true });
  const pending = {
    graphId: 'release-loop', runId: 'waiting', status: 'awaiting-approval', path: ['prepare', 'approve-publish'], executed: 1,
    nodes: [{ nodeId: 'prepare', ok: true, output: 'raw secret stdout\n{"outcome":"ready","summary":"Ready"}' }],
    // #36491: a card binds the input it showed; a fresh runner pending always carries this pin.
    // Literal = sha256 of the bytes {"version":"0.3.30"} (computed outside the product).
    input: { version: '0.3.30' },
    pending: { nodeId: 'approve-publish', message: 'Publish?', since: '2026-09-29T00:00:00Z', inputSha256: INPUT_SHA256 },
  };
  writeFileSync(join(dir, 'waiting.json'), JSON.stringify(pending));
  writeFileSync(join(dir, 'done.json'), JSON.stringify({ ...pending, runId: 'done', pending: { ...pending.pending, decision: 'approved' } }));
  writeFileSync(join(dir, 'waiting.json.2.decision.json'), '{}');
  return { root, dir, pending };
}

function request(path: string, method = 'GET', body?: unknown, authorized = true) {
  const bus = new NexusEventBus();
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  state.bus = bus;
  return routeRequest(new Request(`http://localhost${path}`, {
    method,
    headers: authorized ? { authorization: 'Bearer owner-secret', 'sec-fetch-site': 'cross-site' } : { 'sec-fetch-site': 'cross-site' },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  }), { state, registry: new TabRegistry(state), eventBus: bus, metaApi: { bearerToken: 'owner-secret', noAuth: false } },
  { requestIP: () => ({ address: '203.0.113.1' }) } as never, null, createDevProxyRuntimeRef());
}

test('pending runs only; structured recent values without stdout; newest first', async () => {
  const { root, dir, pending } = fixture();
  rmSync(join(dir, 'waiting.json.2.decision.json'));
  writeFileSync(join(dir, 'older.json'), JSON.stringify({ ...pending, runId: 'older', pending: { ...pending.pending, since: '2026-09-28T00:00:00Z' }, nodes: [] }));
  writeFileSync(join(dir, 'waiting.json.contexts'), '{}');
  writeFileSync(join(dir, 'many.json'), JSON.stringify({ ...pending, runId: 'many', pending: { ...pending.pending, message: 'Publish many?', since: '2026-09-27T00:00:00Z' },
    nodes: Array.from({ length: 6 }, (_, index) => ({ nodeId: `step-${index}`, ok: index !== 5, output: `stdout-${index}` })) }));
  const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals'), { root, authorize: () => true });
  expect(response.status).toBe(200);
  const { items } = await response.json() as { items: Array<Record<string, unknown>> };
  expect(items).toHaveLength(3);
  expect(items.map((item) => item.runId)).toEqual(['waiting', 'older', 'many']);
  expect(items[2]!.recent).toEqual(Array.from({ length: 5 }, (_, index) => ({ nodeId: `step-${index + 1}`, ok: index !== 4 })));
  expect(items[0]).toEqual({ graphId: 'release-loop', runId: 'waiting', nodeId: 'approve-publish', message: 'Publish?', since: pending.pending.since,
    path: pending.path, irreversible: true, recent: [{ nodeId: 'prepare', ok: true, outcome: 'ready', summary: 'Ready' }] });
  expect(JSON.stringify(items)).not.toContain('raw secret stdout');
});

test('questions asked for by name stand in the list at once, one that is gone hides no other, and none stands twice', async () => {
  const { root, pending } = fixture();
  const dir = join(root, 'graph-runs', 'action-run'); mkdirSync(dir, { recursive: true });
  for (const run of ['one', 'two']) writeFileSync(join(dir, `${run}.json`), JSON.stringify({ ...pending, graphId: 'action-run', runId: run }));
  writeFileSync(join(dir, 'broken.json'), '{');
  const list = async (names: string) => ((await (await handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals${names}`), { root, authorize: () => true })).json()) as { items: { graphId: string; runId: string }[] }).items.filter(one => one.graphId === 'action-run').map(one => one.runId);
  expect((await list('')).length).toBe(1); // alike: one of several
  expect((await list('?names=action-run/one,action-run/two,action-run/gone,action-run/broken,../x,action-run/one/more')).sort()).toEqual(['one', 'two']);
});

test('rule question expiry uses its ask-time policy on both list and individual reads', async () => {
  const { root, pending } = fixture();
  const dir = join(root, 'graph-runs', 'event-rule-run'); mkdirSync(dir, { recursive: true });
  const write = (since: string) => writeFileSync(join(dir, 'r.json'), JSON.stringify({ ...pending, graphId: 'event-rule-run', runId: 'r', pending: { ...pending.pending, since } }));
  write('2030-01-01T12:30:00.000Z');
  for (const path of ['/v1/graph-approvals', '/v1/graph-approvals/event-rule-run/r']) {
    const response = await handleGraphApprovals(new Request(`http://localhost${path}`), { root, authorize: () => true });
    const body = await response.json() as { items: Array<{ graphId: string; dueAt?: string }> };
    expect(body.items.find(item => item.graphId === 'event-rule-run')?.dueAt).toBe('2030-01-02T12:30:00.000Z');
  }
  write('invalid');
  const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals/event-rule-run/r'), { root, authorize: () => true });
  const body = await response.json() as { items: Array<{ dueAt?: string }> };
  expect(body.items[0]?.dueAt).toBeUndefined();
});

test('one question by name is read now: the waiting one comes, a decided or unknown one does not, and only for the owner', async () => {
  const { root, dir, pending } = fixture();
  const ask = async (run: string, own = true) => {
    const response = await handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals/release-loop/${run}`), { root, authorize: () => own });
    return { status: response.status, runs: ((await response.json()) as { items?: Array<{ runId: string }> }).items?.map(item => item.runId) };
  };
  expect(await ask('waiting')).toEqual({ status: 200, runs: [] }); // its decision lies beside it
  rmSync(join(dir, 'waiting.json.2.decision.json'));
  // an older question that reads the same stands for both in the list; by name each is found
  writeFileSync(join(dir, 'older.json'), JSON.stringify({ ...pending, runId: 'older', pending: { ...pending.pending, since: '2026-09-28T00:00:00Z' } }));
  expect(await ask('waiting')).toEqual({ status: 200, runs: ['waiting'] });
  expect(await ask('older')).toEqual({ status: 200, runs: ['older'] });
  expect(await ask('done')).toEqual({ status: 200, runs: [] });
  expect(await ask('nothing')).toEqual({ status: 200, runs: [] });
  expect(await ask('up%2Fdown')).toEqual({ status: 200, runs: [] });
  expect(await ask('waiting', false)).toEqual({ status: 401, runs: undefined });
});

test('a person sees neither the questions of headquarters\' own graphs nor one question twice, and never loses one of their own', async () => {
  const { root, dir, pending } = fixture();
  rmSync(join(dir, 'waiting.json.2.decision.json'));
  const put = (graphId: string, runId: string, over: Record<string, unknown> = {}) => {
    mkdirSync(join(root, 'graph-runs', graphId), { recursive: true });
    writeFileSync(join(root, 'graph-runs', graphId, `${runId}.json`), JSON.stringify({ ...pending, graphId, runId, ...over }));
  };
  const asks = (since: string, message = 'Publish?') => ({ pending: { ...pending.pending, message, since } });
  put('land-train', 'a', asks('2026-12-04T00:00:00Z', 'a car')); put('land-train', 'b', asks('2026-12-05T00:00:00Z', 'a car')); put('heal-loop', 'c');
  put('my-graph', 'first', asks('2026-09-01T00:00:00Z')); put('my-graph', 'second', asks('2026-09-02T00:00:00Z')); put('my-graph', 'other', asks('2026-09-03T00:00:00Z', 'Send it?'));
  put('my-graph', 'elsewhere', { ...asks('2026-09-04T00:00:00Z'), nodes: [{ nodeId: 'prepare', ok: true, output: '{"outcome":"ready","summary":"Another text"}' }] });
  const get = async (query: string, federation: boolean) => {
    const response = await handleGraphApprovals(new Request(`http://localhost/v1/graph-approvals${query}`), { root, federation, authorize: () => true });
    return ((await response.json()) as { items: Array<{ graphId: string; runId: string; same?: number }> }).items.map(i => `${i.graphId}/${i.runId}${i.same ? ` x${i.same}` : ''}`).sort();
  };
  const own = ['my-graph/elsewhere', 'my-graph/first x2', 'my-graph/other', 'release-loop/waiting'];
  expect(await get('', true)).toEqual(own);
  expect(await get('?for=operations', true)).toEqual(['heal-loop/c', 'land-train/a x2', ...own]);
  const marked = await (await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals?for=operations'), { root, federation: true, authorize: () => true })).json() as { items: Array<{ graphId: string; operations?: true }> };
  expect(marked.items.filter(i => i.operations).map(i => i.graphId).sort()).toEqual(['heal-loop', 'land-train']);
  expect(await get('', false)).toEqual(['heal-loop/c', 'land-train/a x2', ...own]); // a customer's PC: every graph is their own
  decideGraphApproval('my-graph', 'first', 'rejected', 'test', root);
  expect(await get('', true)).toEqual(['my-graph/elsewhere', 'my-graph/other', 'my-graph/second', 'release-loop/waiting']); // the next one follows
});

test('POST decides with runner claim, hides the run on next GET; 404/409/400 and owner authentication', async () => {
  const { root, dir } = fixture();
  const url = 'http://localhost/v1/graph-approvals/release-loop/waiting';
  const deps = {
    root,
    decisions: createGraphDecisionRing({ now: () => Date.parse('2026-09-30T09:00:00Z') }),
    authorize: (req: Request) => req.headers.get('authorization') === 'Bearer owner-secret',
    authReason: (req: Request) => req.headers.get('authorization') === 'Bearer owner-secret' ? 'bearer-match' : undefined,
  };
  const call = (path: string, method = 'GET', body?: unknown, auth = true) => handleGraphApprovals(new Request(path, {
    method, headers: auth ? { authorization: 'Bearer owner-secret' } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), deps);
  expect((await call('http://localhost/v1/graph-approvals', 'GET', undefined, false)).status).toBe(401);
  expect((await call(url, 'POST', { decision: 'approved' }, false)).status).toBe(401);
  expect((await call(url, 'POST', { decision: 'yes' })).status).toBe(400);
  expect((await call('http://localhost/v1/graph-approvals/release-loop/missing', 'POST', { decision: 'approved' })).status).toBe(404);
  expect((await call('http://localhost/v1/graph-approvals/%2e%2e/waiting', 'POST', { decision: 'approved' })).status).toBe(404);
  rmSync(join(dir, 'waiting.json.2.decision.json'));
  expect((await call('http://localhost/v1/graph-approvals')).status).toBe(200);
  const approved = await call(url, 'POST', { decision: 'approved' });
  expect(approved.status).toBe(200);
  expect(await approved.json()).toEqual({ graphId: 'release-loop', runId: 'waiting', decision: 'approved' });
  expect(JSON.parse(readFileSync(join(dir, 'waiting.json.2.decision.json'), 'utf8'))).toMatchObject({ nodeId: 'approve-publish', decision: 'approved', decidedBy: 'pwa:bearer-match',
    inputSha256: 'f08694eca6870c7c40c4944026b8e76ff441c127f80d885a776131f70f760da4' });
  expect(JSON.parse(readFileSync(join(dir, 'waiting.json'), 'utf8')).pending.decision).toBeUndefined();
  await expect((await call('http://localhost/v1/graph-approvals')).json()).resolves.toEqual({
    items: [],
    decided: [{ graphId: 'release-loop', runId: 'waiting', nodeId: 'approve-publish', decision: 'approved', decidedAt: '2026-09-30T09:00:00.000Z' }],
  });
  expect((await call(url, 'POST', { decision: 'rejected' })).status).toBe(409);
  // A refused (409) decision is not recorded.
  expect(((await (await call('http://localhost/v1/graph-approvals')).json()) as { decided: unknown[] }).decided).toHaveLength(1);
});

test('an answer that names another approval step is refused and decides nothing; the shown step is accepted', async () => {
  const { root, dir } = fixture();
  const file = join(dir, 'waiting.json.2.decision.json');
  rmSync(file);
  const post = (body: unknown) => handleGraphApprovals(new Request('http://localhost/v1/graph-approvals/release-loop/waiting',
    { method: 'POST', body: JSON.stringify(body) }), { root, authorize: () => true, authReason: () => 'bearer-match', decisions: createGraphDecisionRing() });
  const shown = { nodeId: 'approve-publish', since: '2026-09-29T00:00:00Z' };
  for (const other of [{ ...shown, nodeId: 'prepare' }, { ...shown, since: '2026-09-28T00:00:00Z' }, { ...shown, since: null }]) {
    const refused = await post({ decision: 'approved', ...other });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: 'changed' });
    expect(existsSync(file)).toBe(false);
  }
  expect((await post({ decision: 'approved', ...shown })).status).toBe(200);
  expect(existsSync(file)).toBe(true);
});

test('a run that moves to its next approval after the comparison refuses the old card: no decision file for either step', async () => {
  const shown = { nodeId: 'approve-publish', since: '2026-09-29T00:00:00Z' };
  // The next approval is another step, or the same step visited again.
  for (const nextStep of ['approve-announce', 'approve-publish']) {
    const { root, dir, pending } = fixture();
    rmSync(join(dir, 'waiting.json.2.decision.json'));
    const moveOn: typeof decideGraphApproval = (...args) => {
      writeFileSync(join(dir, 'waiting.json'), JSON.stringify({ ...pending, path: [...pending.path, nextStep],
        pending: { ...pending.pending, nodeId: nextStep, since: '2026-09-29T00:01:00Z' } }));
      return decideGraphApproval(...args);
    };
    const post = (body: unknown, decide = moveOn) => handleGraphApprovals(new Request('http://localhost/v1/graph-approvals/release-loop/waiting',
      { method: 'POST', body: JSON.stringify(body) }), { root, authorize: () => true, authReason: () => 'bearer-match', decisions: createGraphDecisionRing(), decide });
    expect((await post({ decision: 'approved', ...shown })).status).toBe(409);
    expect([2, 3].map(n => existsSync(join(dir, `waiting.json.${n}.decision.json`)))).toEqual([false, false]);
    // The new step is still answerable by its own card.
    expect((await post({ decision: 'approved', nodeId: nextStep, since: '2026-09-29T00:01:00Z' }, decideGraphApproval)).status).toBe(200);
    expect(existsSync(join(dir, 'waiting.json.3.decision.json'))).toBe(true);
  }
});

test('HTTP dispatcher uses owner checkAuth for both routes', async () => {
  const { root, dir } = fixture();
  rmSync(join(dir, 'waiting.json.2.decision.json'));
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    expect((await request('/v1/graph-approvals', 'GET', undefined, false))?.status).toBe(401);
    expect((await request('/v1/graph-approvals/release-loop/waiting', 'POST', { decision: 'approved' }, false))?.status).toBe(401);
    const ask = async () => await (await request('/v1/graph-approvals'))?.json() as { items: unknown[]; counting?: boolean };
    let first = await ask();
    expect(first).toMatchObject({ items: [], counting: true });
    for (const end = Date.now() + 10_000; first.counting && Date.now() < end; first = await ask()) await Bun.sleep(20);
    expect(first.items).toHaveLength(1);
    expect(first).not.toHaveProperty('counting');
    const approved = await request('/v1/graph-approvals/release-loop/waiting', 'POST', { decision: 'approved' });
    expect(approved?.status).toBe(200);
    expect(await approved?.json()).toEqual({ graphId: 'release-loop', runId: 'waiting', decision: 'approved' });
    const after = await (await request('/v1/graph-approvals'))?.json() as { items: unknown[]; decided: Array<Record<string, unknown>> };
    expect(after.items).toEqual([]);
    expect(after.decided[0]).toMatchObject({ graphId: 'release-loop', runId: 'waiting', nodeId: 'approve-publish', decision: 'approved' });
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
  }
});

test('a decision needs a bearer token: same-origin alone is refused with 403 and writes nothing', async () => {
  const { root, dir } = fixture();
  rmSync(join(dir, 'waiting.json.2.decision.json'));
  for (const authReason of ['same-origin', undefined]) {
    const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals/release-loop/waiting', {
      method: 'POST', body: JSON.stringify({ decision: 'approved' }),
    }), { root, authorize: () => true, authReason: () => authReason });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'pairing-required' });
  }
  expect(existsSync(join(dir, 'waiting.json.2.decision.json'))).toBe(false);
  const list = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals'), { root, authorize: () => true, authReason: () => 'same-origin' });
  expect(((await list.json()) as { items: unknown[] }).items).toHaveLength(1);
});

function sameOriginRequest(path: string, method = 'GET', body?: unknown, bearer = false) {
  const bus = new NexusEventBus();
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  state.bus = bus;
  return routeRequest(new Request(`http://localhost${path}`, {
    method,
    headers: { 'sec-fetch-site': 'same-origin', origin: 'http://localhost', ...(bearer ? { authorization: 'Bearer owner-secret' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), { state, registry: new TabRegistry(state), eventBus: bus, metaApi: { bearerToken: 'owner-secret', noAuth: false } },
  { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, createDevProxyRuntimeRef());
}

test('same-origin PWA: list passes, decision needs the paired token even though checkAuth reports same-origin first', async () => {
  const { root, dir } = fixture();
  rmSync(join(dir, 'waiting.json.2.decision.json'));
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    expect((await sameOriginRequest('/v1/graph-approvals'))?.status).toBe(200);
    const refused = await sameOriginRequest('/v1/graph-approvals/release-loop/waiting', 'POST', { decision: 'approved' });
    expect(refused?.status).toBe(403);
    expect(existsSync(join(dir, 'waiting.json.2.decision.json'))).toBe(false);
    const paired = await sameOriginRequest('/v1/graph-approvals/release-loop/waiting', 'POST', { decision: 'approved' }, true);
    expect(paired?.status).toBe(200);
    expect(JSON.parse(readFileSync(join(dir, 'waiting.json.2.decision.json'), 'utf8'))).toMatchObject({ decision: 'approved', decidedBy: 'pwa:bearer-match' });
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
  }
});

test('decision ring: newest first, capped, ages out with the injected clock', () => {
  let now = 0;
  const ring = createGraphDecisionRing({ capacity: 3, maxAgeMs: 1_000, now: () => now });
  for (const runId of ['a', 'b', 'c', 'd']) {
    ring.record({ graphId: 'g', runId, nodeId: 'n', decision: runId === 'b' ? 'rejected' : 'approved' });
    now += 100;
  }
  expect(ring.list().map((entry) => entry.runId)).toEqual(['d', 'c', 'b']);
  expect(ring.list()[2]).toEqual({ graphId: 'g', runId: 'b', nodeId: 'n', decision: 'rejected', decidedAt: new Date(100).toISOString() });
  now = 1_150; // b (t=100) is 1050ms old → gone; c (t=200) stays
  expect(ring.list().map((entry) => entry.runId)).toEqual(['d', 'c']);
  now = 10_000;
  expect(ring.list()).toEqual([]);
});

test('default ring caps at 100 and keeps 30 minutes', () => {
  let now = 0;
  const ring = createGraphDecisionRing({ now: () => now });
  for (let i = 0; i < 120; i += 1) ring.record({ graphId: 'g', runId: `r${i}`, nodeId: 'n', decision: 'approved' });
  expect(ring.list()).toHaveLength(100);
  expect(ring.list()[0]!.runId).toBe('r119');
  now = 30 * 60 * 1000 + 1;
  expect(ring.list()).toEqual([]);
});

// WATCH-APPROVAL-TIERS — a wrist may approve only what the graph itself declares reversible.
test.each([
  ['irreversible: false', false],
  ['irreversible: true', true],
  ['', true],
] as const)('a paused graph approval whose recipe says «%s» is listed with irreversible=%p', async (line, expected) => {
  const root = mkdtempSync(join(tmpdir(), 'graph-approvals-grade-'));
  roots.push(root);
  writeFileSync(join(root, 'recipes.yaml'), `ask:\n  approval: Continue?\n${line ? `  ${line}\n` : ''}`);
  const path = join(root, 'graded.yaml');
  writeFileSync(path, `graph_id: graded
version: 1
entry_node: ask
terminal_nodes: [done, failed]
nodes:
  - { node_id: ask, kind: hitl, recipe: 'approval:ask', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: ask, on: outcome, map: { ok: done, fail: failed, error: failed } }
`);
  expect((await runGraph(path, { quiet: true, deps: { root } })).status).toBe('awaiting-approval');
  const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals'), { root, authorize: () => true });
  const { items } = await response.json() as { items: Array<{ graphId: string; irreversible: unknown }> };
  expect(items.map((item) => [item.graphId, item.irreversible])).toEqual([['graded', expected]]);
});

test('a grade that is not exactly false is refused at load or read as irreversible', async () => {
  const { root, dir, pending } = fixture();
  rmSync(join(dir, 'waiting.json.2.decision.json'));
  writeFileSync(join(dir, 'waiting.json'), JSON.stringify({ ...pending, pending: { ...pending.pending, irreversible: 'false' } }));
  const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals'), { root, authorize: () => true });
  expect((await response.json() as { items: Array<{ irreversible: unknown }> }).items[0]!.irreversible).toBe(true);
  expect(() => recipesFor(join(root, 'graph.yaml'), 'ask:\n  approval: Continue?\n  irreversible: "false"\n')).toThrow('invalid recipe: ask');
});

async function listedGrades(root: string): Promise<unknown[][]> {
  const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals'), { root, authorize: () => true });
  const { items } = await response.json() as { items: Array<{ nodeId: string; irreversible: unknown }> };
  return items.map((item) => [item.nodeId, item.irreversible]);
}

test('an approval node the graph grew while running is irreversible even when it borrows a reversible recipe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-approvals-grown-'));
  roots.push(root);
  writeFileSync(join(root, 'recipes.yaml'), 'first:\n  command: "exit 0"\nask:\n  approval: Continue?\n  irreversible: false\n');
  const path = join(root, 'grown.yaml');
  writeFileSync(path, `grow: on
graph_id: grown
version: 1
entry_node: first
terminal_nodes: [done, failed]
nodes:
  - { node_id: first, kind: agent, recipe: 'cmd:first', max_visits: 2 }
  - { node_id: ask, kind: hitl, recipe: 'approval:ask', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: first, on: outcome, map: { ok: ask, fail: failed, error: failed } }
  - { from: ask, on: outcome, map: { ok: done, fail: failed, error: failed } }
`);
  const entries: DecisionEntry[] = [];
  const deps = { root, growthScope: 'task-agent' as const, runBash: async () => ({ stdout: '{"outcome":"new"}\n', stderr: '', exitCode: 0 }),
    growthDecision: { list: () => entries, ledger: { raiseOnce: (value: Record<string, unknown>) => {
      const entry = { ...value, id: 'D-grown', status: 'open' } as DecisionEntry; entries.push(entry); return entry; } } },
    // 출처: #51398 — the grown node asks once; one visit is all this scene needs
    growthProposer: () => ({ node: { nodeId: 'grown-ask', kind: 'agent' as const, recipe: 'approval:ask', maxVisits: 1,
      contract: { inputs: [], tools: 'read-only' as const, outputs: [] } }, returnTo: 'ask', reason: 'ask again' }) };
  const parked = await runGraph(path, { quiet: true, deps });
  expect(parked.growthPark?.approval).toBe('Continue?');
  entries[0] = { ...entries[0]!, status: 'decided', choice: 'a', decidedBy: { kind: 'human' } } as DecisionEntry;
  const waiting = await runGraph(path, { quiet: true, resumeRunId: parked.runId, deps });
  expect([waiting.status, waiting.pending?.nodeId]).toEqual(['awaiting-approval', 'grown-ask']);
  expect(await listedGrades(root)).toEqual([['grown-ask', true]]);
});

test('a choice among three exits is irreversible even with a reversible recipe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-approvals-choice-'));
  roots.push(root);
  writeFileSync(join(root, 'recipes.yaml'), 'ask:\n  approval: Which?\n  irreversible: false\n');
  const path = join(root, 'choice.yaml');
  writeFileSync(path, `graph_id: choice
version: 1
entry_node: ask
terminal_nodes: [done, failed]
nodes:
  - { node_id: ask, kind: hitl, recipe: 'approval:ask', max_visits: 1, hitl: { options: [{ key: a, exit: a }, { key: b, exit: b }, { key: c, exit: c }] } }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: ask, on: outcome, map: { a: done, b: done, c: failed, fail: failed, error: failed } }
`);
  expect((await runGraph(path, { quiet: true, deps: { root } })).pending?.choices).toHaveLength(3);
  expect(await listedGrades(root)).toEqual([['ask', true]]);
});

test('the shipped lecture note graph waits at its outline with a reversible approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-approvals-lecture-'));
  roots.push(root);
  const run = await runGraph(join(import.meta.dir, '../../../graphs/lecture/lecture-note.yaml'), { quiet: true, input: { folder: root },
    deps: { root, runBash: async () => ({ stdout: '{"outcome":"ok"}\n', stderr: '', exitCode: 0 }) } });
  expect(run.status).toBe('awaiting-approval');
  expect(await listedGrades(root)).toEqual([['confirm', false]]);
});

test.each(['node run.ts', 'pay invoice', 'delete record', 'send mail', 'approve expense', 'change permission'])(
  'runner pins danger in the next node: %s', async (command) => {
    const root = mkdtempSync(join(tmpdir(), 'grade-next-')); roots.push(root);
    writeFileSync(join(root, 'recipes.yaml'), `ask:\n  approval: Continue?\n  irreversible: false\nstep:\n  command: '${command}'\n`);
    const path = join(root, 'graph.yaml');
    writeFileSync(path, `graph_id: graded
version: 1
entry_node: ask
terminal_nodes: [done]
nodes:
  - { node_id: ask, kind: hitl, recipe: 'approval:ask', max_visits: 1 }
  - { node_id: step, kind: agent, recipe: 'cmd:step', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: ask, to: step }
  - { from: step, to: done }
`);
    const state = await runGraph(path, { quiet: true, deps: { root } });
    expect(state.pending?.irreversible).not.toBe(false);
    const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals'), { root, authorize: () => true });
    expect((await response.json() as { items: Array<{ irreversible: boolean }> }).items[0]!.irreversible).toBe(true);
  },
);

test.each([['송금 요청', true], ['delete record', true], ['노트를 확인해 주세요', false]] as const)('a message waiting from before, «%s», is listed with irreversible=%p', async (message, expected) => {
  const { root, dir, pending } = fixture();
  rmSync(join(dir, 'waiting.json.2.decision.json'));
  const neutral = join(dir, '../neutral');
  mkdirSync(neutral);
  rmSync(join(dir, 'waiting.json'));
  writeFileSync(join(neutral, 'waiting.json'), JSON.stringify({ ...pending, graphId: 'neutral',
    pending: { ...pending.pending, nodeId: 'confirm', message, irreversible: false } }));
  const response = await handleGraphApprovals(new Request('http://localhost/v1/graph-approvals'), { root, authorize: () => true });
  expect((await response.json() as { items: Array<{ irreversible: boolean }> }).items[0]!.irreversible).toBe(expected);
});
