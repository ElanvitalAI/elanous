import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { verdictHolds } from '../../../kit/gate-desk/verdict-wait.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-F77B63F0985ABB42EB97-4785-PROOF',
  title: 'Gate verdict retains stable avoided and room-zero causes',
  async run(ctx) {
    const now = 1_700_000_000_000;
    const kinds = loadJobKinds();
    const observations: { why: string; code: string; status: string; launches: number }[] = [];
    for (const reverse of [false, true]) {
      const store = fileDeskStore(join(ctx.universeRoot, reverse ? 'reverse' : 'forward'), () => now);
      for (let i = 0; i < 4; i++) {
        const running = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: `running-${i}`, version: 'sim', build: 'sim' } }, now).job;
        store.write({ ...running, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
      }
      const job = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'waiting', version: 'sim', build: 'sim', avoid_hosts: 'host-b' } }, now).job;
      const hosts = [{ host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] }, { host: 'host-b', free: 4, slotCap: 4, tags: ['capability:userns'] }];
      const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => reverse ? [...hosts].reverse() : hosts, registryHosts: () => new Set(['host-a', 'host-b']), launch: () => 1, alive: () => true, kill: () => {} });
      observations.push({ why: report.waiting?.find(row => row.key === job.key)?.why ?? 'missing', code: verdictHolds([job], report, [])?.[0]?.code ?? 'missing', status: store.read(job.key)?.status ?? 'missing', launches: report.launched.length });
    }
    ctx.recorder.event('gate-verdict', { observations });
    for (const value of observations) {
      if (value.why !== 'host-a: room-0 (available 0, need 1), host-b: avoided, host-a busy (4 slots; 4/4 used), no seat available' || value.code !== 'no lane room' || value.status !== 'queued' || value.launches !== 0) {
        return simWorldFailure(`unexpected gate verdict: ${JSON.stringify(value)}`);
      }
    }
    return { ok: true };
  },
}];
