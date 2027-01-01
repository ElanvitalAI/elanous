import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { dispatchOnce, fileDeskStore, finish, submit } from './index.js';
import { liveDispatch, loadJobKinds } from './live.js';
import { deskRoot } from './paths.js';
import { loadIncidentPolicy, readIncidents } from '../incident/index.js';

test('JOB-KIND-ZERO-SUCCESS-ALARM opens an incident even after infra requeue', () => {
  const root = mkdtempSync(join(tmpdir(), 'job-kind-zero-success-'));
  try {
    let now = Date.now();
    const kinds = loadJobKinds();
    const store = fileDeskStore(deskRoot(root), () => now);
    const host = 'sim-gate';
    const boundary = { room: () => [], launch: () => null };
    for (let n = 0; n < kinds.desk.zeroSuccess!.minRuns; n++) {
      const job = submit(store, kinds, { kind: 'land-facts', by: 'SIM', params: { pr: String(n), head: 'abc', fp: 'fp' } }, ++now).job;
      const report = dispatchOnce(store, kinds, {
        nowMs: ++now, runnerHost: host, room: () => [{ host, free: 1 }],
        held: row => row.key === job.key ? null : 'fixture: separate attempt', registryHosts: () => new Set([host]), launch: () => 1, alive: () => true, kill: () => {},
      });
      expect(report.launched.map(row => row.key)).toEqual([job.key]);
      finish(store, job.key, job.attempt, { rc: null, failed: true, why: 'infra invalid-commit' }, ++now);
      expect(liveDispatch(root, ++now, boundary).infraRequeued?.map(row => row.key)).toEqual([job.key]);
    }
    const policy = loadIncidentPolicy().policy!;
    expect(readIncidents({ stateRoot: root, policy }).filter(row => row.key === 'job-kind-zero-success:land-facts')).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const seed of [1, 2, 3]) {
  test(`gate-host/JOB-KIND-ZERO-SUCCESS-ALARM seed ${seed}, both engines`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'desk-alarm-scene-'));
    try {
      const summary = await runSimWorlds({ worldId: 'gate-host', only: 'JOB-KIND-ZERO-SUCCESS-ALARM',
        stateRoot, runId: `seed-${seed}`, seed, engine: 'both', expectBaseFile: null, isolate: 'inline' });
      expect(summary.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
      expect(summary.ok).toBe(true);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 120_000); // 18 to 23 s a seed on a calm check server: under load it ran past 30 s and read as a failure of the PR
}
