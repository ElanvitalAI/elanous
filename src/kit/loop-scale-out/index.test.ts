// Unit & integration tests for src/kit/loop-scale-out and agent.yaml `scale:` schema validation.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  desiredCapsuleCount,
  ScaleOutExecutor,
  shardKeyFor,
  type GuardianBudgetGate,
  type ScaleHostCapacity,
  type ScaleWorkItem,
} from './index.js';
import { lintAgentDir, lintAgentYaml } from '../../loop-agent/v3/agent-yaml.js';
import { createAgentScaleOutExecutor } from '../../loop-agent/v3/scale-out-kind.js';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';

const REPO = resolve(import.meta.dir, '../../..');

function makeSoulDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'scale-yaml-'));
  writeFileSync(join(d, 'soul.md'), '# test soul\n');
  return d;
}

const baseYaml = (extra = ''): string => `apiVersion: elanous/loop-agent@3
manifest: { name: a1, version: 0.1.0, requires: { executor: loop-agent@3, kits: [kpi, loop-scale-out], node_kinds: [gate, loop-scale-out.dispatch], facts: [] }, provides: { agent: a1, kpis: [k1] } }
identity: { id: a1, soul: soul.md }
soul: { purpose: keep queue bounded, values: [facts first], do_not: [never double sign], voice: short, serves: [OP] }
supervisor: { duty: veto }
policies: { k1_min: 1, q_target: 10, max_par: 6, per_host: 3, lease_ttl: 4 }
kpis: [{ name: k1, at_least: $policies.k1_min }]
wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: '{stateRoot}/sim/wake' }] } } } }
body: { entry_node: s, terminal_nodes: [done], nodes: [{ node_id: s, kind: loop-scale-out.dispatch }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }] }
${extra}`;

describe('agent.yaml scale: block & loop-scale-out kit', () => {
  test('shipped judge-butler/agent.yaml compiles scale: block cleanly with zero errors', () => {
    const res = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), {
      triggersDir: join(REPO, 'graphs', 'triggers'),
    });
    expect(res.ok, JSON.stringify(res.errors)).toBe(true);
    expect(res.compiled?.scale).toEqual({
      queueAgeTargetMin: 10,
      maxParallel: 8,
      perHost: 4,
      shardBy: 'cell+head',
      leaseTtlMin: 2,
    });
  });

  test('scale: validation accepts valid $policies refs and loudly refuses malformed fields', () => {
    const dir = makeSoulDir();
    try {
      const ok = lintAgentYaml(
        baseYaml('scale: { queue_age_target_min: $policies.q_target, max_parallel: $policies.max_par, per_host: $policies.per_host, shard_by: cell+head, lease_ttl_min: $policies.lease_ttl }'),
        dir,
      );
      expect(ok.ok, JSON.stringify(ok.errors)).toBe(true);
      expect(ok.compiled?.scale).toEqual({
        queueAgeTargetMin: 10,
        maxParallel: 6,
        perHost: 3,
        shardBy: 'cell+head',
        leaseTtlMin: 4,
      });

      const badShard = lintAgentYaml(
        baseYaml('scale: { queue_age_target_min: 10, max_parallel: 6, per_host: 3, shard_by: random }'),
        dir,
      );
      expect(badShard.ok).toBe(false);
      expect(badShard.errors.join(' | ')).toContain('scale.shard_by');

      const badPerHost = lintAgentYaml(
        baseYaml('scale: { queue_age_target_min: 10, max_parallel: 2, per_host: 4, shard_by: cell+head }'),
        dir,
      );
      expect(badPerHost.ok).toBe(false);
      expect(badPerHost.errors.join(' | ')).toContain('scale.per_host (4) cannot exceed scale.max_parallel (2)');

      const missingScale = lintAgentYaml(baseYaml(''), dir);
      expect(missingScale.ok).toBe(true);
      expect(() => createAgentScaleOutExecutor(missingScale.compiled!, { registry: new WorkerRegistryStore(':memory:') })).toThrow('has no scale: policy');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('shardKeyFor, desiredCapsuleCount, WorkerRegistryStore atomic lease/fencing, and budget refusal', () => {
    const t0 = Date.parse('2026-12-01T00:00:00.000Z');
    let nowMs = t0;
    const itemA: ScaleWorkItem = {
      id: 'w1',
      kind: 'judge-candidate',
      cell: 'cell-a',
      head: 'abcdef1234567890abcdef1234567890abcdef12',
      pr: 41001,
      enqueuedAtMs: t0,
      estDurationMs: 60_000,
      estCostUsd: 1,
    };
    expect(shardKeyFor('cell+head', itemA)).toBe('CELL-A@abcdef123456');
    expect(shardKeyFor('cell', itemA)).toBe('CELL-A');
    expect(shardKeyFor('pr+head', itemA)).toBe('PR#41001@abcdef123456');
    expect(shardKeyFor('item', itemA)).toBe('w1');

    const policy = { queueAgeTargetMin: 10, maxParallel: 4, perHost: 2, shardBy: 'cell+head' as const, leaseTtlMin: 2 };
    expect(desiredCapsuleCount({ policy, queue: [], activeCount: 0, totalHostSlots: 4, nowMs })).toBe(0);

    const registry = new WorkerRegistryStore(':memory:', () => new Date(nowMs));
    try {
      registry.upsertHost({ name: 'node-1', principal: 'p-1', elsEndpoint: 'http://127.0.0.1:8793', heartbeatTtlMs: 600_000 });
      const hosts: ScaleHostCapacity[] = [{ name: 'node-1', freeSlots: 2, healthy: true }];
      const exec = new ScaleOutExecutor({ agentId: 'judge-butler', policy, registry, now: () => nowMs });
      const allowAll: GuardianBudgetGate = { authorize: () => ({ ok: true }) };
      const denyAll: GuardianBudgetGate = { authorize: () => ({ ok: false, reason: 'cap' }) };

      exec.enqueue([itemA], nowMs);
      expect(exec.dispatchTick({ hosts, budgetGate: denyAll, nowMs })).toHaveLength(0);
      expect(exec.metrics.budgetRefusedCount).toBe(1);
      expect(exec.droppedShardCount()).toBe(0);

      const [first] = exec.dispatchTick({ hosts, budgetGate: allowAll, nowMs });
      expect(first?.generation).toBe(1);
      expect(exec.activeElsTabs()).toHaveLength(1);

      // Kill first capsule and expire its 2-min lease -> reassigned with generation 2; stale generation 1 fenced.
      expect(exec.killCapsule(first!.capsuleId, nowMs)).toBe(true);
      nowMs += 3 * 60_000;
      const [second] = exec.dispatchTick({ hosts, budgetGate: allowAll, nowMs });
      expect(second?.generation).toBe(2);
      expect(exec.commitLease(first!, nowMs)).toEqual({ ok: false, reason: 'stale-generation' });
      expect(exec.commitLease(second!, nowMs)).toEqual({ ok: true, generation: 2 });
      expect(exec.activeRegistryWorkers()).toHaveLength(0);
      expect(exec.activeElsTabs()).toHaveLength(0);
      expect(exec.metrics.scaledToZeroCount).toBe(1);
    } finally {
      registry.close();
    }
  });
});
