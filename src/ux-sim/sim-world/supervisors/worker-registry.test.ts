import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
const restartScene = 'SUP-WORKER-STALL-RESTART';
// Match the loaded-host allowance for 20 in-process runs in bus-public-contract.test.ts.
const sceneTimeoutMs = 30_000;
const ids = ['SUP-WORKER-STALL-RESTART', 'SUP-WORKER-ORPHAN-STOP', 'SUP-WORKER-APPROVAL-CARD', 'SUPERVISE-VIA-WORKER-REGISTRY-1'];
const registrationScene = 'SUPERVISE-VIA-WORKER-REGISTRY-3';
const recoveredScene = 'SUP-WORKER-STALL-RECOVERED';
const shardExpect = (id: string): string => join(packRoot, `expect/supervisors/${id}.json`);

async function expectGreenScenes(ids: readonly string[], expectFile = join(packRoot, 'expect/supervisors.json')): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'worker-registry-scene-'));
  try {
    for (const id of ids) for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorldPackInProcess({ world: 'supervisors', only: id, seed, engine: 'both', packRoot,
        expectFile, expectBaseFile: null, runDir: join(root, `${id}-${seed}`) });
      expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine].filter(Boolean).join(':')).sort()).toEqual(['graph:pass:pass', 'legacy:pass:pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('run-doctor S-E: shipped policy sends exactly one seat-control migrate for one stalled census worker', async () => {
  await expectGreenScenes([restartScene]);
}, sceneTimeoutMs);

test('registry orphan, approval, and shared supervision scenes execute shipped YAML on both engines for seeds 1-5', async () => {
  await expectGreenScenes(ids);
}, sceneTimeoutMs);

test('registration and policy: worker-watch acts through v3 rights and resolves after_min from agent.yaml', async () => {
  await expectGreenScenes([registrationScene], shardExpect(registrationScene));
}, sceneTimeoutMs);

test('run-doctor recheck: a stalled worker that recovers before the act gets no restart call', async () => {
  await expectGreenScenes([recoveredScene], shardExpect(recoveredScene));
}, sceneTimeoutMs);

test('integrated registry persists exactly one orphan stop and excludes the exited child on restart', async () => {
  const id = 'GOAL-SUPERVISE-VIA-WORKER-REGISTRY-7-PROOF';
  await expectGreenScenes([id], shardExpect(id));
}, sceneTimeoutMs);

test('concurrent run-doctor ticks defer the second restart of the same stalled census worker', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-registry-race-'));
  const now = Date.parse('2026-12-04T00:00:00Z');
  let clock = now - 20 * 60_000;
  const store = new WorkerRegistryStore(':memory:', () => new Date(clock));
  store.registerWorker({ id: 'worker-pane-1', kind: 'pane-agent', owner: 'HAND-1' });
  store.setActualState('worker-pane-1', 'stalled');
  clock = now;
  const card = loadCard('run-doctor');
  const body: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };
  const calls: string[] = [];
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const deps = {
    census: async () => buildWorkerCensus({
      hands: [{ seat: 'HAND-1', home: 'OP', state: 'working', stalled: true, since: now - 20 * 60_000, address: 'w1/t1/p1' }],
      discovery: null,
      registry: store.listWorkers().map(row => ({ ...row, stateSince: store.stateSince(row.id, row.actualState) })),
      policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now,
    }),
    doors: {
      restart: async (id: string) => { calls.push(id); await blocked; },
      stop: async () => { throw new Error('unexpected stop'); },
      card: async () => { throw new Error('unexpected card'); },
    },
  };
  const ports = (instance: string): AgentPorts => ({ memory: fileAgentMemory(join(root, instance), card.id, card.supervisor), post: () => null, beat: () => {} });
  const a = ports('a'), b = ports('b');
  const ticks = [supervisorTick(card, body, a, new Date(now), undefined, undefined, undefined, deps),
    supervisorTick(card, body, b, new Date(now), undefined, undefined, undefined, deps)];
  try {
    // The first tick holds the restart door open; the concurrent tick defers instead of double-entering.
    const deadline = Date.now() + 5_000;
    while (calls.length < 1 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    expect(calls).toEqual(['HAND-1']);
    await Promise.race(ticks); // the deferred tick settles while the door is still held
    expect(calls).toEqual(['HAND-1']);
    expect([a, b].filter(p => p.memory.cases().some(c => c.kind === 'act-deferred'))).toHaveLength(1);
    expect([a, b].flatMap(p => p.memory.cases().filter(c => c.kind === 'act-failed'))).toHaveLength(0);
  } finally {
    release();
    await Promise.allSettled(ticks);
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, sceneTimeoutMs);
