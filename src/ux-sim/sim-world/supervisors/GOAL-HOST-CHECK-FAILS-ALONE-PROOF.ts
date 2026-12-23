// HOST-CHECK-FAILS-ALONE · test universe: the shipped readiness sweep and policy over synthetic hosts.
// S: one sweep checks every server. C: an error while one server was judged ended the sweep, so no verdict after it was written; the old
//    ones aged out and healthy servers took no work. Q: does an error stay with its own server, without calling that server unreachable?
import assert from 'node:assert/strict';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SweepDeps } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fact = (host: string): HostFact => ({ host, roles: ['gate'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', tags: ['role:gate', 'os:linux'] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-CHECK-FAILS-ALONE-PROOF', title: 'An error while one server is checked does not take the verdicts of the others',
  async run(ctx) {
    try {
      const now = new Date(), epoch = Math.floor(+now / 1000), written: string[] = [];
      const good = ['os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok', 'repo=/work', 'modules=/work', 'native=ok',
        'disk_free_kb=209715200', 'mem_total_kb=33554432', 'epoch=' + epoch, 'head_epoch=' + epoch].join('\n');
      const sweep = async (broken: readonly string[]) => {
        written.length = 0;
        const deps: SweepDeps = { policy: loadReadinessPolicy(), done: null, hosts: ['a', 'b', 'c', 'd'].map(fact), tipEpoch: epoch, now: () => now,
          ssh: async host => { if (broken.includes(host)) throw Error('unreadable record'); return { status: host === 'd' ? 255 : 0, stdout: host === 'd' ? '' : good, stderr: '', startMs: +now, endMs: +now }; },
          writeRows: rows => { written.push(...rows.map(r => r.host)); return rows.length; } };
        const r = await sweepReadiness(deps);
        return { written: [...written].sort(), results: r.results.map(x => `${x.host}:${x.outcome}`).sort(), failed: r.writeFailed };
      };
      const one = await sweep(['b']), all = await sweep(['a', 'b', 'c', 'd']);
      ctx.recorder.event('sweep.alone', { one, all });
      // the first server is good, the second breaks, the third is still judged, the fourth really does not answer
      assert.deepEqual(one, { written: ['a', 'c'], results: ['a:ready', 'c:ready', 'd:unreachable'], failed: ['b: check error unreadable record'] });
      assert.deepEqual([all.written, all.results, all.failed.length], [[], [], 4]);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
