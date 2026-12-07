import { join } from 'node:path';
import { readLedger, tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { pickHost, resolveFacts } from '../../../kit/resource-facts/index.js';
import { readWorldActors } from '../../../kit/resource-facts/facts.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TIMEOUT-IS-ALLOCATION-SIGNAL',
  title: 'Timeouts produce allocation evidence without PR RED',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const head = 'a'.repeat(40);
    const receipt: Receipt = { dir: join(ctx.universeRoot, 'receipt'), head, host: 'overloaded-fixture', focused: ['src/fixture.test.ts'], rawDir: ctx.universeRoot };
    const calls: Array<{ host: string; at: number }> = [];
    let clock = Date.parse('2026-12-03T00:00:00Z');
    async function inject(number: number) {
      const pr: PrInfo = { number, head, base: 'main', draft: false, state: 'OPEN', title: 'fixture', author: 'fixture', files: ['src/fixture.ts'] };
      const result = await tickLand({
        now: () => new Date(clock), stateRoot, mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => receipt, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async (_pr, r) => {
          calls.push({ host: r.host, at: clock });
          return r.host === 'healthy-fixture' ? { rc: 0, text: 'OK' } : { rc: 6, text: 'timeout host=overloaded-fixture step=ratchet-preflight elapsed=120000 limit=120000 load=19\nSTOP preflight rc=124' };
        },
        post: () => {}, record: () => {},
      });
      if (!calls.length) throw new Error(`fixture did not reach the land timeout device: ${JSON.stringify(result)}`);
    }
    const rows = () => readResourceLedger(resourceLedgerPath(stateRoot)) as unknown as readonly Record<string, unknown>[];
    await inject(101);
    const timeout = rows().find(row => row.event === 'timeout');
    const landRows = readLedger(stateRoot);
    const refusal = landRows.find(row => row.event === 'refused');
    const red = landRows.filter(row => row.event === 'refused' && (row.cls === 'ratchet-preflight' || row.cls === 'pregate-red')).length;
    ctx.recorder.event('timeout-observed', { resourceRows: rows(), landRows, calls });
    if (!timeout || timeout.host !== 'overloaded-fixture' || timeout.step !== 'ratchet-preflight' || timeout.elapsed !== 120000 || timeout.limit !== 120000 || timeout.load !== 19) {
      return { ok: false, reason: 'timeout event with host, step, elapsed, limit and load is missing from the resource ledger', diff: `timeout_records_allocation_signal_without_pr_red: timeout=${JSON.stringify(timeout ?? null)} classification=${refusal?.cls ?? 'none'} red=${red}` };
    }
    if (refusal?.cls !== 'ratchet-unmeasured' || red !== 0) {
      return { ok: false, reason: 'ratchet timeout is not unmeasured or is classified as RED', diff: `timeout_records_allocation_signal_without_pr_red: classification=${refusal?.cls ?? 'none'} red=${red}` };
    }
    clock += 60000;
    await inject(102);
    clock += 60000;
    await inject(103);
    const retry = calls.find(call => call.host === 'healthy-fixture');
    const facts = resolveFacts({ actors: readWorldActors(resourceLedgerPath(stateRoot), new Date(clock)).actors, policy: { hosts: {
      'overloaded-fixture': { roles: ['gate'], health: 'healthy', ncpu: 8 },
      'healthy-fixture': { roles: ['gate'], health: 'healthy', ncpu: 8 },
    } } });
    const selected = pickHost('pregate', {
      facts: { ...facts, hosts: facts.hosts.filter(host => host.host === 'overloaded-fixture' || host.host === 'healthy-fixture') },
      probe: host => ({ host, reachable: true, load1: host === 'overloaded-fixture' ? 19 : 1, ncpu: 8 }),
      leaseFull: new Set(), recordDispatch: false,
    });
    const hostState = facts.hosts.find(host => host.host === 'overloaded-fixture');
    ctx.recorder.event('reallocation-observed', { resourceRows: rows(), calls, selected, hostState });
    if (hostState?.health !== 'unhealthy' || !retry || retry.at - calls[0]!.at > 300000 || selected.host !== 'healthy-fixture' || selected.candidates.includes('overloaded-fixture')) {
      return { ok: false, reason: 'repeated timeouts have no degraded-host rerun within five minutes', diff: `repeated_timeouts_degrade_and_rerun_within_five_minutes: health=${hostState?.health ?? 'missing'} retry=${JSON.stringify(retry ?? null)} candidates=${JSON.stringify(selected.candidates)}` };
    }
    const metric = rows().find(row => row.event === 'host-timeout-metric' && row.host === 'overloaded-fixture');
    if (!metric || metric.timeoutRate !== 1 || metric.reallocationDelayMs !== retry.at - calls[0]!.at) {
      return { ok: false, reason: 'host timeout rate and reallocation delay are not observed', diff: `host_metrics_explain_reallocation: ${JSON.stringify(metric ?? null)}` };
    }
    return { ok: true };
  },
}];
