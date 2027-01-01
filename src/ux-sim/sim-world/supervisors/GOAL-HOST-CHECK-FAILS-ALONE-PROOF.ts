// HOST-CHECK-FAILS-ALONE: the shipped readiness sweep over synthetic outside-server facts.
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SweepDeps } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const fact = (host: string): HostFact => ({ host, roles: ['gate'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', tags: ['role:gate', 'os:linux'] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-CHECK-FAILS-ALONE-PROOF', title: 'An error while one server is checked does not take the verdicts of the others',
  async run(ctx) {
    const errors: string[] = [];
    const equal = (part: string, what: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part} ${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    try {
      const now = new Date(), epoch = Math.floor(+now / 1000);
      const good = ['os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok', 'repo=/work', 'modules=/work', 'native=ok', 'pty_spawn=ok',
        'disk_free_kb=209715200', 'root_free_kb=314572800', 'mem_total_kb=33554432', 'epoch=' + epoch, 'head_epoch=' + epoch].join('\n');
      const hosts = ['a', 'b', 'c', 'd'].map(fact);
      const callChecks: string[][] = [];
      const sweep = async (broken: readonly string[]) => {
        const written: string[] = [], called: string[] = [];
        const deps: SweepDeps = { policy: loadReadinessPolicy(), done: null, hosts, tipEpoch: epoch, now: () => now,
          ssh: async host => { called.push(host); if (broken.includes(host)) throw Error('unreadable record'); return { status: host === 'd' ? 255 : 0, stdout: host === 'd' ? '' : good, stderr: '', startMs: +now, endMs: +now }; },
          writeRows: rows => { written.push(...rows.map(r => r.host)); return rows.length; } };
        const report = await sweepReadiness(deps);
        callChecks.push([...called].sort());
        return { called: called.sort(), written: written.sort(), results: report.results.map(x => `${x.host}:${x.outcome}`).sort(), failed: [...report.writeFailed].sort() };
      };
      type Observed = Awaited<ReturnType<typeof sweep>>;
      const checkFailure = (part: string, observed: Observed) => equal(part, 'only the throwing server must have a check failure', ['b: check error unreadable record'], observed.failed);
      const checkOthers = (part: string, observed: Observed) => {
        // Walk the very list passed to the product, including both ready and genuinely unreachable hosts.
        for (const { host } of hosts.filter(h => h.host !== 'b')) {
          equal(part, `verdict for ${host}`, [`${host}:${host === 'd' ? 'unreachable' : 'ready'}`], observed.results.filter(r => r.startsWith(`${host}:`)));
        }
      };
      const checkNotSilent = (part: string, observed: Observed) => equal(part, 'the exception must not become unreachable', [], observed.results.filter(r => r === 'b:unreachable'));
      const cases: { part: string; event: readonly string[]; expect: (part: string, observed: Observed) => void }[] = [
        { part: 'C1.1', event: ['b'], expect: checkFailure },
        { part: 'C1.2', event: ['b'], expect: checkOthers },
        { part: 'C1.3', event: ['b'], expect: checkNotSilent },
        { part: 'E1.1', event: ['b'], expect: checkFailure },
        { part: 'E1.2', event: ['b'], expect: checkOthers },
        { part: 'E1.3', event: ['b'], expect: checkNotSilent },
        { part: 'U1.1', event: ['b'], expect: checkFailure },
        { part: 'U1.2', event: ['b'], expect: checkOthers },
        { part: 'U1.3', event: ['b'], expect: checkNotSilent },
      ];
      for (const row of cases) {
        try { row.expect(row.part, await sweep(row.event)); }
        catch (error) { errors.push(`${row.part} sweep must complete: expected a report, observed ${String(error)}`); }
      }
      // Preserve the original single-error and all-error cases as well as their exact checks.
      const one = await sweep(['b']), all = await sweep(hosts.map(h => h.host));
      ctx.recorder.event('sweep.alone', { one, all });
      for (const called of callChecks) equal('C1.2', 'all servers contacted in each sweep', hosts.map(h => h.host).sort(), called);
      equal('C1.1', 'single error sweep', { written: ['a', 'c'], results: ['a:ready', 'c:ready', 'd:unreachable'], failed: ['b: check error unreadable record'] }, { written: one.written, results: one.results, failed: one.failed });
      equal('C1.1', 'all error sweep', [[], [], 4], [all.written, all.results, all.failed.length]);
    } catch (error) { errors.push(`C1.1 scene must complete: expected a report, observed ${String(error)}`); }
    return errors.length ? simWorldFailure(errors.join('\u2028')) : { ok: true };
  },
}];
