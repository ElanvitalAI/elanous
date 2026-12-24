import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit, type DeskDeps } from '../../../kit/gate-desk/index.js';
import { deskRoot, laneRoomByHost, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

// Observe the desk's actual placement candidates as well as the started jobs. A 3:1
// result alone can be produced by unrelated lane limits even with separate ledgers.
export function checkHostShareRows(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome {
  const kinds = loadJobKinds();
  const now = Date.UTC(2026, 11, 17);
  const run = (name: string, caps: Record<string, number>, gates: number, tests: number) => {
    const store = fileDeskStore(deskRoot(join(ctx.universeRoot, ctx.engine, name)), () => now);
    for (let i = 0; i < tests; i++) submit(store, kinds, { kind: 'offload-run', by: 'caller',
      params: { snapshot: 'a'.repeat(40), cmd: '["bun","test"]', cwd: '.', nonce: String(i) } }, now - 23 * 60_000);
    for (let i = 1; i <= gates; i++) submit(store, kinds, { kind: 'pregate-light', by: 'author',
      params: { pr: String(i), head: 'b'.repeat(40), p0: '1' } }, now - 1);
    const hosts = Object.keys(caps);
    const candidates: Array<{ kind: string; hosts: Array<{ host: string; free: number | undefined; spent: number | undefined }> }> = [];
    const deps: DeskDeps = {
      nowMs: now, runnerHost: ctx.engine, alive: () => true, kill: () => {}, launch: () => 123,
      registryHosts: () => new Set(hosts),
      room: lane => laneRoomByHost(hosts.map(host => ({ host, ok: true, why: '', capacity: 12, active: 0, ncpu: 32, load1: 1 })),
        1, 1, host => caps[host]!, () => ({ guardian: { capacity: { load_line: 0.5 } } }), undefined, undefined, lane),
      place: input => {
        candidates.push({ kind: input.kind, hosts: input.candidates.map(h => ({ host: h.host, free: h.free, spent: h.spent })) });
        return input.candidates.map(h => h.host);
      },
    };
    const report = dispatchOnce(store, kinds, deps);
    return { launched: report.launched.map(({ kind, host }) => `${kind}@${host}`), candidates };
  };
  const splitExpected = ['pregate-light@worker', 'pregate-light@worker', 'pregate-light@worker', 'offload-run@worker'];
  for (const row of ['E1', 'U1']) {
    const result = run(`row-${row}`, { worker: 4 }, 3, 5);
    const firstTest = result.candidates.find(c => c.kind === 'offload-run');
    const observed = { launched: result.launched, firstTest: firstTest?.hosts };
    const expected = { launched: splitExpected, firstTest: [{ host: 'worker', free: 1, spent: 3 }] };
    if (JSON.stringify(observed) !== JSON.stringify(expected))
      return simWorldFailure(`${row} shared host split is wrong: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`, `${row} shared host split is wrong`);
  }
  // Measured free room and the slot pool have different origins: lowering only
  // the host cap must not overwrite the other host's cap or measured room.
  const facts = [
    { host: 'alpha', ok: true, why: '', capacity: 2, active: 0, ncpu: 32, load1: 1 },
    { host: 'beta', ok: true, why: '', capacity: 8, active: 0, ncpu: 32, load1: 1 },
  ];
  const rooms = [4, 1].map(alphaCap => laneRoomByHost(facts, 1, 1, host => host === 'alpha' ? alphaCap : 5,
    () => ({ guardian: { capacity: { load_line: 0.5 } } })));
  const roomExpected = [
    [{ host: 'alpha', free: 2, slotCap: 4 }, { host: 'beta', free: 5, slotCap: 5 }],
    [{ host: 'alpha', free: 1, slotCap: 1 }, { host: 'beta', free: 5, slotCap: 5 }],
  ];
  if (JSON.stringify(rooms) !== JSON.stringify(roomExpected))
    return simWorldFailure(`C1 host slot provenance is wrong: expected ${JSON.stringify(roomExpected)}, observed ${JSON.stringify(rooms)}.`, 'C1 host slot provenance is wrong');
  const multi = run('row-C1', { alpha: 2, beta: 4 }, 3, 5);
  const totals = Object.fromEntries(['alpha', 'beta'].map(host => [host, multi.launched.filter(j => j.endsWith(`@${host}`)).length]));
  const order = multi.launched.map(j => j.split('@')[0]);
  const observed = { totals, order };
  const expected = { totals: { alpha: 2, beta: 4 }, order: ['pregate-light', 'pregate-light', 'pregate-light', 'offload-run', 'offload-run', 'offload-run'] };
  if (JSON.stringify(observed) !== JSON.stringify(expected))
    return simWorldFailure(`C1 multi-host allocation is wrong: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`, 'C1 multi-host allocation is wrong');
  return { ok: true };
}
