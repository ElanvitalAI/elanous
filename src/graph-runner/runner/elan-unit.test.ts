// WEAVE-ELAN-NODE proof (universe ops-synthetic): a real runGraph meets a weave node `call: elan:<template>@^1`, starts ONE task
// Elan through an injected template door (a fake brain/body world), and takes its end back as the node exit.
// C1 · U1 (elan:writer@1 → one Elan → envelope → done) · E1 (the Elan dies mid-task → failed with reason · the run continues on the
// failed edge) · refusals at load (missing · resident) · the hire wizard's «hire as node» diff passes the apply gate AND runs ·
// seeded scenes.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../runner.js';
import type { ArtifactEnvelope } from '../../kit/elan-organ/artifact.js';
import { draftElanBundle, hireGraphYaml } from '../../loop-agent/v3/agent-draft.js';
import { checkHireGraph, readElanTemplate } from '../../loop-agent/v3/hire-checks.js';
import type { ElanRequest } from '../../loop-agent/v5/elan-life.js';
import { createElanUnitHandler, liveElanStart, resolveElanUnit, type ElanCellEnd, type ElanCellStart } from './elan-unit.js';

setDefaultTimeout(60_000);
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

const template = readElanTemplate('mission');

/** A task template beside the weave (elans/<id>/) drafted by the hire wizard's own writer from the shipped mission template. */
function writeTemplate(root: string, id: string): void {
  const bundle = draftElanBundle({ id, title: `${id} cell`, soul: `write what the weave asks (${id})` }, template);
  const dir = join(root, 'elans', id);
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(bundle.files)) writeFileSync(join(dir, name), text);
}

const weave = (id: string, call: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: weave with one Elan cell }
entry: write
nodes:
  - { id: write, type: subgraph, call: '${call}', with: { goal: write the weekly digest }, budget: { inner_steps: 4 } }
  - { id: after-fail, type: gate }
edges:
  - { from: write, on: outcome, map: { done: done, failed: after-fail } }
  - { from: after-fail, on: outcome, map: { ok: failed, failed: failed } }
terminal: [done, failed]
`;

function setup(withTemplate = true): { root: string; graph: string } {
  const root = mkdtempSync(join(tmpdir(), 'elan-unit-'));
  roots.push(root);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  if (withTemplate) writeTemplate(root, 'writer');
  const graph = join(root, 'weave.yaml');
  writeFileSync(graph, weave('weave-cell', 'elan:writer@^1'));
  return { root, graph };
}

type World = 'done' | 'failed' | 'die' | 'refuse';
const envelope = (id: string): ArtifactEnvelope => ({ apiVersion: 'elanous/elan-artifact@1', id: `writer.${id}`, kind: 'doc', title: 'digest',
  path: `/sim/${id}.md`, producedBy: { elan: id, template: 'writer', role: 'writer' }, version: 1, facts: { words: 120 } });

/** The fake template door: one Elan per call · the world decides its end. */
function fakeStart(world: World, seen: { calls: ElanRequest[]; dirs?: string[] }): ElanCellStart {
  return async (_template, req, _ctx, dir) => {
    seen.calls.push(req);
    seen.dirs?.push(dir);
    if (world === 'refuse') return { refused: 'no body for this brain right now' };
    const id = `e${seen.calls.length}`;
    const done: Promise<ElanCellEnd> = world === 'die'
      ? Promise.reject(new Error('body process exited 137 mid-task'))
      : Promise.resolve(world === 'done' ? { verdict: 'done', reason: 'probe:artifact ok', artifacts: [envelope(id)] } : { verdict: 'failed', reason: 'done-when not met', artifacts: [] });
    return { id, done };
  };
}

async function run(world: World, graphOverride?: { root: string; graph: string }) {
  const { root, graph } = graphOverride ?? setup();
  const seen = { calls: [] as ElanRequest[] };
  const state = await runGraph(graph, { runId: `cell-${world}`, quiet: true, input: { ask: 'the run ask' },
    deps: { root: join(root, 'state'), inProcessHandlers: { 'elan-unit': createElanUnitHandler({ start: fakeStart(world, seen) }) } } });
  const rec = state.nodes.find(n => n.nodeId === 'write');
  if (typeof rec?.output !== 'string') throw new Error(`cell node: ${state.status} ${rec?.error ?? state.reason ?? ''}`);
  return { state, out: JSON.parse(rec.output) as { outcome: string; result: Record<string, any>; evidence: Record<string, any> }, seen };
}

test('U1 · C1: elan:writer@1 on a fake brain → one task Elan with the node goal → envelope → exit done · a unitCalls row', async () => {
  const { state, out, seen } = await run('done');
  expect(seen.calls).toHaveLength(1);
  expect(seen.calls[0]!.goal).toBe('write the weekly digest');
  expect(state.status).toBe('done');
  expect([...state.path]).toEqual(['write', 'done']);
  expect(out.outcome).toBe('done');
  expect(out.result.envelopes.map((e: ArtifactEnvelope) => e.id)).toEqual(['writer.e1']);
  expect(state.unitCalls?.[0]).toMatchObject({ node: 'write', unit: 'elan-unit-writer', exit: 'done', childRunId: 'elan:writer#e1' });
  expect((state.unitCalls?.[0] as { graphRunId?: string } | undefined)?.graphRunId).toBeTruthy();
});

test('E1: the Elan dies mid-task → exit failed with the reason · the run continues on the failed edge', async () => {
  const { state, out } = await run('die');
  expect(out.outcome).toBe('failed');
  expect(out.evidence.reason).toMatch(/died: body process exited 137/u);
  expect([...state.path]).toEqual(['write', 'after-fail', 'failed']);
  expect(state.unitCalls?.[0]?.exit).toBe('failed');
});

test('a refusal at the door and a failed verdict are failed too (never a silent done)', async () => {
  const refused = await run('refuse');
  expect(refused.out.outcome).toBe('failed');
  expect(refused.out.evidence.reason).toMatch(/^refused: /u);
  const failed = await run('failed');
  expect(failed.out.outcome).toBe('failed');
  expect(failed.out.evidence.verdict).toBe('failed');
});

test('refused when the weave loads: no such template · a resident agent · a wrong major', async () => {
  const bare = setup(false);
  await expect(runGraph(bare.graph, { runId: 'nf', quiet: true, input: {}, deps: { root: join(bare.root, 'state') } })).rejects.toThrow(/elan unit refused: elan:writer@\^1 — no task template/u);
  const resident = setup(false);
  mkdirSync(join(resident.root, 'elans', 'writer'), { recursive: true });
  const yaml = template.agentYaml.replace(/^mode: task\n/mu, '');
  writeFileSync(join(resident.root, 'elans', 'writer', 'agent.yaml'), yaml);
  for (const [name, text] of Object.entries(template.files)) writeFileSync(join(resident.root, 'elans', 'writer', name), text);
  expect(() => resolveElanUnit('elan:writer@^1', resident.graph)).toThrow(/elan unit refused/u);
  expect(() => resolveElanUnit('elan:writer@2', setup().graph)).toThrow(/cell contract is @1/u);
});

test('HIRE-ELAN «hire as node»: the wizard diff passes the apply gate and the hired weave runs through the elan: branch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-hire-'));
  roots.push(root);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeTemplate(root, 'researcher');
  const base = `apiVersion: elanous.dev/graph/v2
graph: { id: digest, version: 1.0.0, layer: flow, purpose: digest }
entry: fetch
nodes:
  - { id: fetch, type: gate }
  - { id: publish, type: gate }
edges:
  - { from: fetch, to: publish }
  - { from: publish, to: done }
terminal: [done, failed]
`;
  const next = hireGraphYaml(base, 'researcher', { as: 'node', nodeId: 'research', after: 'fetch', goal: 'find sources', innerSteps: 4 });
  const report = checkHireGraph('digest', base, next);
  expect(report.issues).toEqual([]);
  const graph = join(root, 'digest.yaml');
  writeFileSync(graph, next);
  const seen = { calls: [] as ElanRequest[] };
  const state = await runGraph(graph, { runId: 'hired', quiet: true, input: { ask: 'digest' },
    deps: { root: join(root, 'state'), inProcessHandlers: { 'elan-unit': createElanUnitHandler({ start: fakeStart('done', seen) }) } } });
  expect(state.status).toBe('done');
  expect([...state.path]).toEqual(['fetch', 'research', 'publish', 'done']);
  expect(seen.calls[0]!.goal).toBe('find sources');
  expect(state.unitCalls?.[0]).toMatchObject({ node: 'research', unit: 'elan-unit-researcher', exit: 'done' });
});

test('the Elan started is the template the weave was checked against: two weaves, two local writer templates → each its own dir', async () => {
  const a = setup(); const b = setup();
  const dirs: string[] = [];
  for (const w of [a, b]) {
    const seen = { calls: [] as ElanRequest[], dirs };
    await runGraph(w.graph, { runId: 'pair', quiet: true, input: { ask: 'x' },
      deps: { root: join(w.root, 'state'), inProcessHandlers: { 'elan-unit': createElanUnitHandler({ start: fakeStart('done', seen) }) } } });
  }
  expect(dirs).toEqual([join(a.root, 'elans', 'writer'), join(b.root, 'elans', 'writer')]);
  // the live start opens exactly that dir through the template door (openTemplateElan opts.dir) — two weaves, two different
  // local writer templates (different souls), each open sees its own dir and its own agent.yaml
  writeFileSync(join(b.root, 'elans', 'writer', 'soul.md'), '# writer (weave b)\n');
  const opened: Array<{ template: string; dir: string | undefined }> = [];
  const fakeOpen = (async (template: string, _req: ElanRequest, o: { dir?: string } = {}) => {
    opened.push({ template, dir: o.dir });
    const done = Promise.resolve({ verdict: 'done', reason: 'ok', workdir: null }) as unknown as Promise<import('../../loop-agent/v5/elan-life.js').ElanResult>;
    return { handle: { id: `live-${opened.length}`, done, note: async () => {}, stop: () => {}, progress: () => ({ weight: 'feather', steps: 0, ticks: 0, stage: 'done' }) }, close: () => {} };
  }) as unknown as typeof import('../../loop-agent/v5/elan-cli.js').openTemplateElan;
  for (const w of [a, b]) {
    const state = await runGraph(w.graph, { runId: 'live-local', quiet: true, input: { ask: 'x' },
      deps: { root: join(w.root, 'state'), inProcessHandlers: { 'elan-unit': createElanUnitHandler({ start: liveElanStart(fakeOpen) }) } } });
    expect(state.unitCalls?.[0]?.exit).toBe('done');
  }
  expect(opened).toEqual([{ template: 'writer', dir: join(a.root, 'elans', 'writer') }, { template: 'writer', dir: join(b.root, 'elans', 'writer') }]);
});

test('hire as node into a weave with no failed terminal is refused (a dead Elan must not take the success path)', () => {
  const noFailed = `apiVersion: elanous.dev/graph/v2
graph: { id: digest, version: 1.0.0, layer: flow, purpose: digest }
entry: fetch
nodes:
  - { id: fetch, type: gate }
  - { id: publish, type: gate }
edges:
  - { from: fetch, to: publish }
  - { from: publish, to: done }
terminal: [done]
`;
  expect(() => hireGraphYaml(noFailed, 'researcher', { as: 'node', nodeId: 'research', after: 'fetch', goal: 'find sources', innerSteps: 4 }))
    .toThrow(/needs a `failed` terminal/u);
});

// ── 대표 «시뮬 많이» — seeded worlds: the Elan ends done · failed · dies · is refused ──────────────────────────────────────
function prng(seed: number): () => number { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const WORLDS: readonly World[] = ['done', 'failed', 'die', 'refuse'];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const table: Array<{ seed: number; world: World; exit: string; pass: boolean }> = [];
for (const seed of SEEDS) {
  test(`seeded scene ${seed}: exit = done only when the Elan ended done with its envelope`, async () => {
    const world = WORLDS[Math.floor(prng(seed * 104729)() * WORLDS.length)]!;
    const { state, out } = await run(world);
    const expected = world === 'done' ? 'done' : 'failed';
    const pass = out.outcome === expected && state.unitCalls?.[0]?.exit === expected
      && (expected === 'done' ? out.result.envelopes.length === 1 && state.status === 'done' : [...state.path].includes('after-fail'));
    table.push({ seed, world, exit: out.outcome, pass });
    expect(pass).toBe(true);
  });
}

test('seeded scene table', () => {
  console.log(`[elan-unit] scenes=${table.length} passed=${table.filter(t => t.pass).length}\n${table.map(t => `seed ${t.seed} world ${t.world} exit ${t.exit} ${t.pass ? 'ok' : 'FAIL'}`).join('\n')}`);
  expect(table.length).toBe(SEEDS.length);
  expect(table.some(t => t.world === 'done') && table.some(t => t.world !== 'done')).toBe(true);
});
