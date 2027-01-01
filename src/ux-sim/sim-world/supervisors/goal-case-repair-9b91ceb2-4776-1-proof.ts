import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { verdictHolds } from '../../../kit/gate-desk/verdict-wait.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-9B91CEB2-4776-1-PROOF',
  title: 'Host order preserves one dispatch waiting cause',
  async run(ctx) {
    const now = 1_700_000_000_000, kinds = loadJobKinds();
    const observed: string[] = [], codes: string[] = [];
    for (const reverse of [false, true]) {
      const store = fileDeskStore(join(ctx.universeRoot, reverse ? 'reverse' : 'forward'), () => now);
      for (let i = 0; i < 4; i++) {
        const running = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: `running-${i}`, version: 'sim', build: 'sim' } }, now).job;
        store.write({ ...running, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
      }
      const job = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'waiting', version: 'sim', build: 'sim', avoid_hosts: 'host-b' } }, now).job;
      const hosts = [{ host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] }, { host: 'host-b', free: 4, slotCap: 4, tags: ['capability:userns'] }];
      const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => reverse ? [...hosts].reverse() : hosts, registryHosts: () => new Set(['host-a', 'host-b', 'host-c']), launch: () => 1, alive: () => true, kill: () => {} });
      const why = report.waiting?.find(row => row.key === job.key)?.why ?? 'missing';
      observed.push(why);
      codes.push(verdictHolds([job], report, [])?.[0]?.code ?? 'missing');
      if (report.launched.length !== 0 || store.read(job.key)?.status !== 'queued') return simWorldFailure('expected queued job and no launch');
    }
    const expected = 'host-a: room-0 (available 0, need 1), host-b: avoided, host-a busy (4 slots; 4/4 used), host-c seats unread, no seat available';
    ctx.recorder.event('dispatch-reasons', { observed, codes });
    if (observed[0] !== expected || observed[1] !== expected) return simWorldFailure(`expected ${expected}; observed ${observed.join(' | ')}`);
    if (codes[0] !== 'no lane room' || codes[1] !== 'no lane room') return simWorldFailure(`expected identical verdict causes; observed ${codes.join(' | ')}`);
    return { ok: true };
  },
}];
