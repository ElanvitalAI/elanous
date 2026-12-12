// CANVAS-PORT-MANAGED-POD proof (0.4.12 · ops-synthetic · WORKFLOW-CANVAS §6 ② · §17.7).
// C1 — «managed Pod» on a computer port writes one lease row through the guardian lease door with a cost estimate card before
//      start; the node runs on the leased body and the lease stops when the node ends. (lowering ⊕ real graph runner ⊕ a fake pod
//      boundary — no cloud call)
// E1 — node fails mid-run → lease still stops (no remnant) · a throwing body too · a failed start stops what started.
// U1 — synthetic GPU node → one lease row → stop row after done.
// Sim — seeded weaves (gpu words · ttl · budget · body outcomes) through the real runner: leases live after the run = 0.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lowerGraphV2 } from './lower.js';
import { parseComputerPort, withManagedPod, type PodBoundary } from './managed-pod-port.js';
import { runGraph } from '../graph-runner/runner.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../graph-runner/capabilities.js';
import { dueLeases, loadLeases } from '../res-graphs/burst.js';

const dirs: string[] = [];
const locked: string[] = [];
afterEach(() => {
  for (const d of locked.splice(0)) chmodSync(d, 0o700);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const weave = (port: string) => `apiVersion: elanous.dev/graph/v2
graph: { id: gpu-port, version: 1.0.0, layer: flow, purpose: Render on a rented GPU }
entry: render
nodes:
  - { id: render, type: store, requires: gpu.render@1, with: { scene: s1 }${port} }
edges:
  - { from: render, on: outcome, map: { ok: done, needs-human: failed, failed: failed } }
terminal: [done, failed]
`;

/** A fake pod provider: records every call; start/stop never leave this process. */
function fakePods(opts: { rate?: number; ttl?: number; startThrows?: boolean; afterStart?: () => void } = {}) {
  const calls: string[] = [];
  const live = new Set<string>();
  let n = 0;
  const pods: PodBoundary = {
    quote: ({ gpu }) => { calls.push(`quote:${gpu ?? 'any'}`); return { ratePerHourUsd: opts.rate ?? 0.6, ttlMin: opts.ttl ?? 120 }; },
    start: ({ leaseId }) => { calls.push(`start:${leaseId}`); if (opts.startThrows) throw new Error('no capacity'); const id = `pod-${++n}`; live.add(id); opts.afterStart?.(); return { podId: id }; },
    stop: (podId) => { calls.push(`stop:${podId}`); live.delete(podId); },
  };
  return { pods, calls, live };
}

async function run(port: string, opts: { body?: 'ok' | 'failed' | 'throw'; rate?: number; ttl?: number; startThrows?: boolean; runId?: string; ledgerBreaksAfterStart?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pod-port-'));
  dirs.push(dir);
  const path = join(dir, 'graph.yaml');
  writeFileSync(path, weave(port));
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  const leaseRoot = join(dir, 'res');
  // the lease ledger stops accepting writes once the pod is up (a full disk · a read-only mount)
  const fake = fakePods({ ...opts, ...(opts.ledgerBreaksAfterStart ? { afterStart: () => { chmodSync(leaseRoot, 0o500); locked.push(leaseRoot); } } : {}) });
  const ranOn: Array<unknown> = [];
  const order: string[] = [];
  const body = { id: 'sim-gpu-body', provides: ['gpu.render@1' as const], tier: 'free' as const,
    invoke: (ctx: { body?: unknown }) => {
      ranOn.push(ctx.body ?? 'LOCAL');
      order.push(`run (cards ${existsSync(join(leaseRoot, 'pod-cards.jsonl')) ? 1 : 0})`);
      if (opts.body === 'throw') throw new Error('kernel panic');
      return opts.body === 'failed' ? { ok: false, outcome: 'failed', error: 'render failed' } : { ok: true, outcome: 'ok', result: { frames: 3 } };
    } };
  const registry = registerGraphCapabilityProviderDeclaration(
    registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'gpu.render@1', input: { type: 'object' }, output: { type: 'object' } }),
    withManagedPod(body as never, { leaseRoot, pods: fake.pods, requester: 'sim' }));
  const state = await runGraph(path, { runId: opts.runId ?? 'pod-run', deps: { root: join(dir, 'state'), capabilityProviders: registry } });
  const lines = (f: string) => existsSync(join(leaseRoot, f)) ? readFileSync(join(leaseRoot, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
  return { state, fake, ranOn, order, leases: existsSync(leaseRoot) ? loadLeases(leaseRoot) : [], receipts: lines('receipts.jsonl'), cards: lines('pod-cards.jsonl'), leaseRoot };
}

describe('C1 — managed Pod: one lease row · estimate card before start · runs on the leased body · lease stops', () => {
  test('lowering: managed-pod (short and long form) → node input · bad fields refused · other computer values untouched', () => {
    const ok = lowerGraphV2(weave(', computer: { kind: managed-pod, gpu: a100-80g, ttl_min: 90, budget_usd: 5 }'), { label: 'gpu-port' });
    expect(ok.errors).toEqual([]);
    expect((ok.template?.nodes.find((n) => n.nodeId === 'render')?.input as Record<string, unknown>).computer)
      .toEqual({ kind: 'managed-pod', gpu: 'a100-80g', ttlMin: 90, budgetUsd: 5 });
    expect(parseComputerPort('managed-pod').port).toEqual({ kind: 'managed-pod', gpu: null, ttlMin: null, budgetUsd: null });
    expect(parseComputerPort('auto')).toEqual({ port: null, error: null });
    for (const bad of [', computer: { kind: managed-pod, host: gpu-box-1 }', ', computer: { kind: managed-pod, gpu: "A100 80G" }', ', computer: { kind: managed-pod, ttl_min: 0 }'])
      expect(lowerGraphV2(weave(bad), { label: 'gpu-port' }).errors.map((e) => e.path)).toContain('gpu-port/nodes/0/computer');
    const doubled = weave(', computer: managed-pod').replace('with: { scene: s1 }', 'with: { scene: s1, computer: managed-pod }');
    expect(lowerGraphV2(doubled, { label: 'gpu-port' }).errors.map((e) => e.path)).toContain('gpu-port/nodes/0/computer');
  });

  test('the card is written before start; the body runs on the pod; after the node the pod and the lease are stopped', async () => {
    const r = await run(', computer: { kind: managed-pod, gpu: a100-80g, ttl_min: 90 }');
    expect(r.state.status).toBe('done');
    expect(r.cards).toEqual([expect.objectContaining({ kind: 'pod-cost-estimate', nodeId: 'render', gpu: 'a100-80g', ratePerHourUsd: 0.6, ttlMin: 90, maxUsd: 0.9 })]);
    expect(r.fake.calls).toEqual(['quote:a100-80g', `start:${r.leases[0]!.id}`, 'stop:pod-1']);
    expect(r.order).toEqual(['run (cards 1)']);
    expect(r.ranOn).toEqual([{ kind: 'managed-pod', podId: 'pod-1', leaseId: r.leases[0]!.id }]);
    expect(r.leases).toHaveLength(1);
    expect(r.leases[0]).toMatchObject({ owner: 'weave-node', state: 'stopped', ratePerHourUsd: 0.6, ttlMin: 90 });
    expect(r.receipts.map((x) => x.kind)).toEqual(['lease-requested', 'lease-active', 'lease-stopped']);
    expect(r.fake.live.size).toBe(0);
    const out = JSON.parse(r.state.nodes.find((n) => n.nodeId === 'render')!.output as string) as { evidence: Record<string, unknown> };
    expect(out.evidence).toMatchObject({ leaseId: r.leases[0]!.id, podId: 'pod-1' });
  });

  test('a node without the port runs where it is — no lease, no card, no pod call', async () => {
    const r = await run('');
    expect(r.state.status).toBe('done');
    expect(r.ranOn).toEqual(['LOCAL']);
    expect(r.fake.calls).toEqual([]);
    expect(r.leases).toEqual([]);
  });

  test('an estimate over the node budget stops before start (needs-human) — no lease, no pod', async () => {
    const r = await run(', computer: { kind: managed-pod, ttl_min: 600, budget_usd: 1 }', { rate: 2, ttl: 600 });
    expect(r.cards).toHaveLength(1);
    expect(r.fake.calls).toEqual(['quote:any']);
    expect(r.leases).toEqual([]);
    expect(r.ranOn).toEqual([]);
  });

  test('the burst graph never touches a node-held lease', async () => {
    const r = await run(', computer: managed-pod');
    expect(dueLeases(r.leaseRoot, new Date(Date.now() + 48 * 3_600_000))).toEqual([]);
  });
});

describe('E1 — node fails mid-run → lease still stops (no remnant)', () => {
  test('body returns failed · body throws · start fails → every lease stopped/failed, every started pod stopped', async () => {
    const failed = await run(', computer: managed-pod', { body: 'failed' });
    expect(failed.state.status).toBe('failed');
    expect(failed.leases[0]).toMatchObject({ state: 'stopped' });
    expect(failed.fake.live.size).toBe(0);

    const thrown = await run(', computer: managed-pod', { body: 'throw' });
    expect(thrown.state.status).toBe('failed');
    expect(thrown.leases[0]).toMatchObject({ state: 'stopped' });
    expect(thrown.fake.calls.at(-1)).toBe('stop:pod-1');
    expect(thrown.fake.live.size).toBe(0);

    const noStart = await run(', computer: managed-pod', { startThrows: true });
    expect(noStart.state.status).toBe('failed');
    expect(noStart.ranOn).toEqual([]);
    expect(noStart.leases[0]).toMatchObject({ state: 'failed' });
    expect(noStart.receipts.map((x) => x.kind)).toEqual(['lease-requested', 'lease-stopped']);
  });
});

describe('review r1 — a ledger write that fails after start still stops the pod · the budget holds the unrounded estimate', () => {
  test('lease ledger read-only right after the pod starts → the pod is stopped anyway', async () => {
    const r = await run(', computer: managed-pod', { ledgerBreaksAfterStart: true });
    expect(r.state.status).toBe('failed');
    expect(r.fake.calls.at(-1)).toBe('stop:pod-1');
    expect(r.fake.live.size).toBe(0);
  });

  test('$1.004 estimate against a $1 budget stops before start · exactly $1 runs', async () => {
    const over = await run(', computer: { kind: managed-pod, ttl_min: 60, budget_usd: 1 }', { rate: 1.004, ttl: 60 });
    expect(over.leases).toEqual([]);
    expect(over.fake.calls).toEqual(['quote:any']);
    expect(over.cards[0]).toMatchObject({ maxUsd: 1.01, budgetUsd: 1 });
    const exact = await run(', computer: { kind: managed-pod, ttl_min: 60, budget_usd: 1 }', { rate: 1, ttl: 60 });
    expect(exact.state.status).toBe('done');
    expect(exact.leases[0]).toMatchObject({ state: 'stopped' });
  });
});

describe('U1 — synthetic GPU node', () => {
  test('→ one lease row → stop row after done', async () => {
    const r = await run(', computer: { kind: managed-pod, gpu: l4 }', { runId: 'u1' });
    expect(r.leases).toHaveLength(1);
    const rows = r.receipts.filter((x) => x.lease === r.leases[0]!.id);
    expect(rows.map((x) => x.kind)).toEqual(['lease-requested', 'lease-active', 'lease-stopped']);
    expect(rows.at(-1)).toMatchObject({ owner: 'weave-node', podId: 'pod-1' });
  });
});

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SIM_SEEDS = 24;
describe(`sim — ${SIM_SEEDS} seeded GPU weaves through the real runner`, () => {
  test('one lease per run · card before start · 0 live pods · 0 live leases after every run', async () => {
    let pass = 0;
    const seen = { ok: 0, failed: 0, thrown: 0, startFail: 0, overBudget: 0 };
    for (let seed = 1; seed <= SIM_SEEDS; seed++) {
      const r = rng(seed);
      const gpu = ['l4', 'a100-80g', 'h100'][Math.floor(r() * 3)]!;
      const ttl = 30 + Math.floor(r() * 300);
      const mode = Math.floor(r() * 5);
      const rate = 0.2 + Math.round(r() * 300) / 100;
      const budget = mode === 4 ? Math.max(0.01, Math.round(rate * ttl / 60 * 50) / 100) : 1000;
      const res = await run(`, computer: { kind: managed-pod, gpu: ${gpu}, ttl_min: ${ttl}, budget_usd: ${budget} }`,
        { rate, ttl: 600, body: mode === 1 ? 'failed' : mode === 2 ? 'throw' : 'ok', startThrows: mode === 3, runId: `sim-${seed}` });
      const liveLeases = res.leases.filter((l) => ['requested', 'active', 'draining'].includes(l.state)).length;
      let ok = res.fake.live.size === 0 && liveLeases === 0 && res.cards.length === 1 && res.fake.calls[0] === `quote:${gpu}`;
      if (mode === 4) { seen.overBudget++; ok &&= res.leases.length === 0 && res.fake.calls.length === 1; }
      else {
        ok &&= res.leases.length === 1;
        if (mode === 3) { seen.startFail++; ok &&= res.leases[0]!.state === 'failed' && res.ranOn.length === 0; }
        else {
          ok &&= res.leases[0]!.state === 'stopped' && res.order[0] === 'run (cards 1)';
          if (mode === 0) { seen.ok++; ok &&= res.state.status === 'done'; } else if (mode === 1) seen.failed++; else seen.thrown++;
        }
      }
      expect({ seed, mode, ok }).toEqual({ seed, mode, ok: true });
      if (ok) pass++;
    }
    expect(pass).toBe(SIM_SEEDS);
    for (const k of Object.keys(seen) as Array<keyof typeof seen>) expect(seen[k]).not.toBe(0);
    console.log(`managed-pod sim: seeds ${SIM_SEEDS} · pass ${pass} · ${JSON.stringify(seen)}`);
  }, 120_000); // 출처: 내부 문서 `WORKFLOW-CANVAS` §6 — 24 real runner runs on a loaded host
});
