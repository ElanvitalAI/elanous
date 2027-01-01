import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acceptSpotSignal, spotDrain, spotSafety } from '../../../worker/spot-park.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { nodeCheckpoint, nodePlace, readCheckpointState, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionParkScript } from '../../../kit/fleet-conductor/mission-copy-script.js';
import { liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { dispatchOnce, fileDeskStore, finish } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { git, rig } from '../fleet/spot-edge-conductor.js';
import { makeWorld, runSpotCheckpointScene } from '../fleet/spot-work-checkpoint.js';
import { observeEdgeE, observeEdgeF, observeEdgeH } from '../fleet/spot-edge-gate.js';

test('GOAL-SPOT-PARK-GRACEFUL-PROOF · warning, interruption, durable handoff and fenced retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heal-'));
  try {
    const w = makeWorld(root);
    const source = 'worker-a', next = 'worker-b', id = 'WORK';
    const now = Date.parse('2026-12-21T00:00:00Z'), end = new Date(now + 120_000);
    const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd()));
    const io = { policy, storeAbs: join(root, 'store'), objectsFromAbs: w.hq, remoteRepo: '', url: (h: string) => h === source ? w.spot : w.next };
    const drain = (host: string) => spotDrain(root, host);
    const c = rig(join(root, 'fleet'), id, h => h === source, { drain,
      goingAway: h => drain(h)?.signal === 'interrupt', cancelMission: () => true,
      parkMission: (_h, _b, _id, stopped) => { execFileSync('sh', ['-c', missionParkScript(id, policy, stopped ? 'stopped' : true)], { cwd: w.spot }); return true; },
      fetchCheckpoints: h => liveFetchCheckpoints(h, io), seedResume: (h, ck) => liveSeedResume(h, ck, io),
    }, policy);
    c.hosts = [source];
    nodePlace(c.d(new Date(now)));
    const ledger = readLedger(c.d(end));
    Object.values(ledger.batches)[0]!.executionPath = 'mission';
    writeFileSync(join(c.dir, 'ledger.json'), JSON.stringify(ledger));
    writeFileSync(join(w.spot, 'dirty'), 'in flight');
    const reserved: string[] = [];
    const signal = (kind: 'rebalance' | 'interrupt') => acceptSpotSignal(root, source, kind, end.toISOString(), now,
      h => reserved.push(h), () => { nodeCheckpoint(c.d(new Date(now + 1000))); });
    signal('rebalance');
    expect(reserved).toEqual([source]);
    expect(readCheckpointState(c.d(end)).goals[id]).toBeUndefined();
    c.hosts.push(next);
    signal('interrupt');
    nodeCheckpoint(c.d(new Date(now + 1000)), source);
    expect(readLedger(c.d(end)).goals[id]).toMatchObject({ status: 'verified', cls: 'infra', why: 'infra_interrupted' });
    expect(c.launches).toHaveLength(1);
    const row = readCheckpointState(c.d(end)).goals[id]!;
    expect(git(io.storeAbs, ['show', row.head + ':dirty'])).toBe('in flight');
    nodeCheckpoint(c.d(end)); nodeCheckpoint(c.d(end));
    expect(c.launches.map(x => x.host)).toEqual([source, next]);
    expect(c.launches[1]!.goals[0]!.base).toBe(row.head); // the saved commit: another server does not have this one's branch
    for (const repo of [w.spot, w.next]) expect(git(repo, ['rev-parse', row.branch!]).trim()).toBe(row.head);
    expect(readCheckpointState(c.d(end)).safety).toMatchObject({
      spot_safe_share: 1, lost_work: 0, park_p50_ms: 1000, resume_p50_ms: 119000 });
    expect(spotSafety({}, {}, drain, { mixed: ['mission', 'unknown'] }).spot_safe_share).toBe(0);
    const store = fileDeskStore(join(root, 'desk')), at = end.toISOString();
    for (const kind of ['pregate-light', 'sim-scene']) store.write({ schema: 1, key: kind, kind, by: 'sim', params: {}, attempt: 1,
      host: source, runner: { host: next, pid: 42 }, status: 'running', queuedAt: at, updatedAt: at, submittedAt: at });
    const killed: number[] = [];
    dispatchOnce(store, loadJobKinds(), { nowMs: +end, runnerHost: next, spotSignal: h => drain(h)?.signal,
      room: () => [], launch: () => null, alive: () => true, kill: pid => killed.push(pid) });
    expect(killed).toEqual([42, 42]);
    for (const kind of ['pregate-light', 'sim-scene']) {
      finish(store, kind, 1, { rc: 1 }, +end);
      expect(store.read(kind)).toMatchObject({ status: 'queued', attempt: 2, params: { avoid_hosts: source } });
    }
    const gate = await observeEdgeE(join(root, 'gate'), 1);
    expect(gate.starts).toHaveLength(2);
    expect(gate.afterNotice.host).not.toBe(gate.firstHost);
    expect(gate.final).toMatchObject({ passEvents: 1, rows: 1, sameHead: true });
    expect(observeEdgeF(1).round2).toMatchObject({ onGone: 0, status: 'complete' });
    const review = await observeEdgeH(root, 1, true);
    expect(review.one.tempfail).toBe(true);
    expect(new Set(review.two.dispatched).size).toBe(2);
    expect(review.two.retryFailures).toBe(0);
    expect((await runSpotCheckpointScene(join(root, 'capsule'), true)).next.files).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
