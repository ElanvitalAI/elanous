import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { parseUnionSpec, loadUnionPolicy } from '../../../kit/union-spec/schema.js';
import { runUnionTick, reconcileUnion, type UnionPorts, type Observation } from '../../../kit/union-spec/reconcile.js';
import { reduceRows } from '../../../worker/map-reduce.js';
import type { SimWorldScenario } from '../types.js';

type Scene = 'happy' | 'loss' | 'pace' | 'cost' | 'lease' | 'promotion' | 'cancel' | 'owner' | 'restart' | 'missing-ref' | 'wall';
export async function controllerScene(event: Scene) {
  const root = mkdtempSync(join(tmpdir(), 'union-reconcile-'));
  try {
    const refs = ['one', 'two', 'three'];
    const doc = parseUnionSpec(stringify({
      apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'batch' },
      spec: { goal: 'Read PR refs', bodies: { reader: { needs: { verbs: ['research'], level: 'L1' } } },
        topology: { pattern: 'map-reduce', map: { body: 'reader', over: { items: refs }, shardSize: 1 }, reduce: { strategy: 'concat' } },
        budgets: { members: ['pace', 'cost'].includes(event) ? 1 : refs.length },
        failure: { retry: event === 'missing-ref' ? 0 : 1, relay: true, partial: event === 'missing-ref' ? 'pass' : 'refuse' } },
    }));
    assert.ok(!Array.isArray(doc), JSON.stringify(doc));
    const { levels } = loadUnionPolicy(), starts: Parameters<UnionPorts['start']>[0][] = [];
    const hosts = refs.map((_, i) => ({ host: String(i), os: process.platform, spot: false, available: true,
      brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }));
    const observations = new Map<string, Observation>(), parked: string[] = [], batons: string[] = [];
    let now = 0, share = 0, reductions = 0, crash = event === 'restart';
    const io: UnionPorts = {
      owner: 'batch-owner', now: () => now,
      world: () => ({ room: refs.length, share, brains: {}, manifest: [{ body: 'synthetic', rank: 0, memoryMb: null,
        measured: [], operations: [], capability: { verbs: ['research'], levels: Object.values(levels),
          maxRuntimeMs: Number.MAX_SAFE_INTEGER, idleTimeoutMs: null, checkpoint: true, resume: true, relay: true,
          hosts: [...hosts.slice(starts.length % hosts.length), ...hosts.slice(0, starts.length % hosts.length)],
          brains: ['synthetic'], paths: [] } }] }),
      async start(run) {
        starts.push(run);
        observations.set(run.runId, { state: 'running', gbHours: 0 });
        if (crash) { crash = false; throw new Error('Lost launch acknowledgement'); }
      },
      async observe(r) { return observations.get(r.runId) ?? null; },
      async relay(r) { batons.push(r.runId); },
      async park(r) { parked.push(r.runId); },
      async reduce(key, rows) {
        assert.equal(key, 'batch:reduce');
        reductions++;
        return reduceRows(rows, 'concat', []).output;
      },
    };
    const tick = (cancel = false) => (event === 'happy' ? runUnionTick : reconcileUnion)(root, doc, io, { cancel });
    const last = async (cancel = false) => {
      const result = await tick(cancel);
      assert.ok('last' in result);
      return result.last;
    };
    const complete = (i: number) => observations.set(starts[i]!.runId, { state: 'ok', output: starts[i]!.member, gbHours: 0 });
    if (event === 'lease') {
      const pair = await Promise.all([tick(), tick()]);
      assert.equal(pair.filter(r => 'skipped' in r).length, 1);
    } else {
      if (event === 'restart') await assert.rejects(tick(), /Lost launch/);
      await tick();
    }
    const first = starts[0]!;
    if (event === 'pace' || event === 'cost') {
      assert.equal(starts.length, 1);
      share = event === 'pace' ? doc.spec.budgets.pace.maxShare : 0;
      const gbHours = event === 'cost' ? doc.spec.budgets.gbHours : 0;
      observations.set(first.runId, { state: 'running', gbHours });
      const reason = event === 'cost' ? 'gbHours' : 'pace';
      for (const state of ['running', 'ok']) {
        if (state === 'ok') observations.set(first.runId, { state, output: 'finished', gbHours });
        const row = await last();
        assert.ok(row.kind === 'hold' && row.reason === reason);
        assert.equal(starts.length, 1);
        assert.deepEqual(parked, []);
      }
      if (event === 'pace') { share = 0; await tick(); assert.equal(starts.length, 2); }
      return { ok: true as const };
    }
    assert.equal(starts.length, 3);
    if (event === 'wall' || event === 'cancel') {
      if (event === 'wall') now += parseInt(doc.spec.budgets.wall);
      const row = await last(event === 'cancel');
      assert.ok(row.kind === 'stopped' && row.reason === (event === 'wall' ? 'wall' : 'cancelled'));
      await tick();
      assert.deepEqual(parked, starts.map(s => s.runId));
      return { ok: true as const };
    }
    complete(1); complete(2);
    if (event === 'loss' || event === 'promotion') {
      observations.set(first.runId, { state: 'failed', class: event === 'loss' ? 'infra' : 'isolation',
        reason: event, gbHours: 0 });
      await tick();
      assert.equal(starts.length, 4);
      assert.equal(starts[3]!.member, first.member);
      if (event === 'loss') assert.notEqual(starts[3]!.pick.host, first.pick.host);
      else assert.ok(starts[3]!.pick.level > first.pick.level);
      complete(3);
    } else if (event === 'owner' || event === 'missing-ref') {
      const unreadable = { state: 'failed', class: 'content', reason: 'Unreadable PR ref', gbHours: 0 } as const;
      observations.set(first.runId, unreadable);
      if (event === 'owner') {
        await tick();
        observations.set(starts[3]!.runId, unreadable);
        const row = await last();
        assert.ok(row.kind === 'stopped' && row.owner === io.owner);
        assert.deepEqual(row.failed, [first.member]);
        return { ok: true as const };
      }
    } else {
      observations.set(first.runId, { state: 'running', gbHours: 0, risk: { authNearLimit: true } });
      await tick(); await tick();
      assert.deepEqual(batons, [first.runId]);
      complete(0);
    }
    const row = await last();
    assert.ok(row.kind === 'done');
    assert.deepEqual(row.output, event === 'missing-ref' ? ['s2', 's3'] : ['s1', 's2', 's3']);
    await tick();
    assert.equal(reductions, 1);
    return { ok: true as const };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-UNION-CONTROLLER-RECONCILE-PROOF', title: 'Union replay, relay, promotion and fan-in', run: async () => {
    for (const event of ['happy', 'loss', 'pace', 'cost', 'lease', 'promotion', 'cancel', 'owner', 'restart', 'missing-ref', 'wall'] as const)
      await controllerScene(event);
    return { ok: true };
  } },
  { id: 'UNION-LOST-HOST', title: 'L2 preemption excludes the failed host', run: () => controllerScene('loss') },
  { id: 'UNION-TICK-LEASE', title: 'L2 concurrent controllers launch once', run: () => controllerScene('lease') },
  { id: 'UNION-PACE-HOLD', title: 'L2 subscription pace drains running members', run: () => controllerScene('pace') },
];
