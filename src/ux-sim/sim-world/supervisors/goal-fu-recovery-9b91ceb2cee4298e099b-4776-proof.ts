import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { verdictHolds } from '../../../kit/gate-desk/verdict-wait.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-9B91CEB2CEE4298E099B-4776-PROOF',
  title: 'Gate desk preserves room and avoidance verdict reasons across host order',
  async run(ctx) {
    const now = 1_700_000_000_000;
    const kinds = loadJobKinds();
    const observations: Array<{ why: string | undefined; code: string | undefined; launched: number; status: string | undefined }> = [];
    for (const reverse of [false, true]) {
      const store = fileDeskStore(join(ctx.universeRoot, reverse ? 'reverse' : 'forward'), () => now);
      for (let i = 0; i < 4; i++) {
        const running = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: `running-${i}`, version: 'sim', build: 'sim' } }, now).job;
        store.write({ ...running, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
      }
      const job = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'waiting', version: 'sim', build: 'sim', avoid_hosts: 'host-b' } }, now).job;
      const hosts = [{ host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] }, { host: 'host-b', free: 4, slotCap: 4, tags: ['capability:userns'] }];
      const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => reverse ? [...hosts].reverse() : hosts, registryHosts: () => new Set(['host-a', 'host-b', 'host-c']), launch: () => 1, alive: () => true, kill: () => {} });
      observations.push({ why: report.waiting?.find(row => row.key === job.key)?.why, code: verdictHolds([job], report, [])?.[0]?.code, launched: report.launched.length, status: store.read(job.key)?.status });
    }
    ctx.recorder.event('gate-verdict-room-0', { observations });
    const expected = 'host-a: room-0 (available 0, need 1), host-b: avoided, host-a busy (4 slots; 4/4 used), host-c seats unread, no seat available';
    for (const observation of observations) {
      if (observation.why !== expected || observation.code !== 'no lane room' || observation.launched !== 0 || observation.status !== 'queued') {
        return simWorldFailure(`expected queued/no launch, no lane room and ${expected}; observed ${JSON.stringify(observations)}`);
      }
    }
    return { ok: true };
  },
}];
