import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { answeredByCheapCheck } from '../../../kit/gate-desk/cheap-check.js';
import { deskCapacityLine, liveDeskStore, liveDispatch, liveDispatchRoom, liveScaleTick, loadJobKinds, recordTestStageSignal } from '../../../kit/gate-desk/live.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { stageVerification } from '../../../kit/stage-slots/verify-demand.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';

// C1/U1: real desk submission, world facts, allocator cap, dispatch and capacity projection.
// E1: restoring cheap-check.lane=pregate makes the room/demand/hand dispatch assertions RED.
// E2–E7: process lifecycle n/a; only the runner boundary is synthetic, no process is spawned.
test.each([false, true])('CHEAP-CHECK-OWN-LANE: cheap demand never consumes pregate; fleet=%s', fleet => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-own-lane-'));
  const env = { RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'), RESOURCE_FACTS_POLICY: join(root, 'policy.json'), ELANOUS_STATE_DIR: root };
  const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  try {
    writeFileSync(env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: Object.fromEntries(DEFAULT_HOSTS.map(h => [h.host, { roles: [] }])) }));
    const now = Date.now(), at = new Date(now).toISOString(), kinds = loadJobKinds(), store = liveDeskStore(root);
    const readiness = { at, verdict: 'ready' as const, failed: [],
      passed: ['base', 'gate_mirror', 'pty_spawn', 'root_disk', 'data_disk', 'unheld', 'tailnet_name', 'work_tree', 'git_identity', 'eln_version'], reason: 'Synthetic evidence' };
    recordWorldEvents([{ event: 'world-actor', at: new Date(now - 1).toISOString(), by: 'loop:heal/readiness', actor: {
      id: 'host:synthetic-hand', host: 'synthetic-hand', kind: 'host', mode: 'owner', registered: true, owner: 'RES',
      meta: { roles: ['hand'], ...(fleet ? { paid: true, paidApproved: true, preemptible: true, readiness, capability: healMeasurements(readiness, {}) } : {}), health: 'healthy', registryHealth: 'ready', ncpu: 32, load1: 1, memAvailGb: 123, factsAt: at },
    } }], env.RESOURCE_FACTS_LEDGER);
    resetResourceFactsCache();
    const params = { pr: '42', head: 'a'.repeat(40), main: 'b'.repeat(40) };
    const cheap = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params }, now).job;
    const capacity = liveDispatchRoom(root, now, store);
    expect(capacity.laneCap('cheap-check')).toBe(liveStageSlotsPolicy().stages['cheap-check']!.start);
    expect(capacity.room('cheap-check').map(h => h.host)).toEqual(['synthetic-hand']);
    const scale = liveScaleTick(root, { nowMs: now }, capacity);
    expect(scale.lanes.find(l => l.lane === 'pregate' && !l.jobKind)?.queued).toBe(0);
    expect(scale.lanes.find(l => l.lane === 'cheap-check' && !l.jobKind)).toMatchObject({ queued: 1 });
    expect(scale.lanes.find(l => l.lane === 'cheap-check' && !l.jobKind)!.room).toBeGreaterThan(0); // 출처: #49493 CHEAP-CHECK-OWN-LANE C1 requires nonzero room
    expect(deskCapacityLine(scale, now)).toContain('cheap-check');
    const verify = stageVerification(() => ({ heads: new Map([[42, params.head]]), train: [], jobs: store.list(),
      held: () => null, kinds, hosts: capacity.room('pregate') }), now);
    expect(verify('test', 1, 1, 1)?.demand).toBe(0);
    const report = dispatchOnce(store, kinds, { ...capacity, nowMs: now, runnerHost: 'synthetic-caller',
      alive: () => true, kill() {}, launch: () => 1 });
    const placement = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s)).find(e => e.ev === 'placement');
    expect(placement?.skipped).toEqual({});
    expect(report.launched.map(j => [j.key, j.host])).toEqual([[cheap.key, 'synthetic-hand']]);
    expect(recordTestStageSignal(store, report, root, now, capacity.laneCap('pregate'))).toBe(true);
    const signal = JSON.parse(readFileSync(join(root, 'loop-agents/guardian/stage-signals.jsonl'), 'utf8').trim().split('\n').at(-1)!);
    expect(signal.waiting).toBe(0);

    // A full pregate lane cannot spend cheap-check's independent cap.
    const dir = join(root, 'loop-agents/guardian'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'stage-slots.json'), JSON.stringify({ at, stages: { test: { cap: 1 }, 'cheap-check': { cap: 2 } } })); // 출처: #49493 CHEAP-CHECK-OWN-LANE C1 synthetic unequal lane caps
    const changed = liveDispatchRoom(root, now, store);
    expect(changed.laneCap('pregate')).toBe(1);
    expect(changed.laneCap('cheap-check')).toBe(2);
  } finally {
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    resetResourceFactsCache(); rmSync(root, { recursive: true, force: true });
  }
});

test('current-base cheap GREEN answers a mission pregate through the live dispatch door', () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-reuse-'));
  const saved = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = root;
  try {
    const now = Date.now(), kinds = loadJobKinds(), store = liveDeskStore(root);
    const main = gitAt(process.cwd())(['rev-parse', 'origin/main']).stdout.trim();
    const params = { pr: '42', head: 'a'.repeat(40), main };
    const checked = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params }, now).job;
    const receiptPath = join(root, 'cheap.json');
    const receipt = { key: checked.key, attempt: checked.attempt, head: params.head, main, rc: 0, verdict: 'GREEN', failures: [] };
    writeFileSync(receiptPath, JSON.stringify(receipt));
    store.write({ ...checked, status: 'done', result: { rc: 0, receiptPath } });
    const ask = submit(store, kinds, { kind: 'pregate-light', by: 'mission', params }, now).job;
    for (const extra of ([{ regate: 'security' }, { regate: 'manual' }, { infra_retry: 'retry' }, { merged: 'true' }, { head: 'c'.repeat(40) }] as Record<string, string>[]))
      expect(answeredByCheapCheck(store, kinds, { ...ask, params: { ...params, ...extra } }, main)).toBeNull();
    expect(answeredByCheapCheck(store, kinds, ask, 'd'.repeat(40))).toBeNull();
    for (const change of [{ attempt: checked.attempt + 1 }, { key: 'wrong' }, { main: 'd'.repeat(40) }, { rc: 1 }, { failures: ['red'] }]) {
      writeFileSync(receiptPath, JSON.stringify({ ...receipt, ...change }));
      expect(answeredByCheapCheck(store, kinds, ask, main)).toBeNull();
    }
    writeFileSync(receiptPath, JSON.stringify(receipt));
    const report = liveDispatch(root, now, { room: () => [], launch: () => { throw Error('Duplicate pregate launched'); } });
    expect(report.launched).toEqual([]);
    expect(store.read(ask.key)).toMatchObject({ status: 'done', result: { rc: 0, receiptPath } });
    expect(readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8')).toContain('cheap-check GREEN');
  } finally {
    if (saved === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
