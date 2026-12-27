import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit, type RoomHost } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

/** The live dispatcher and policy; only the hosts, the clock and the start of a program are stand-ins. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50674',
  title: 'Landing checks fill the measured seats of a host and a comparison takes one per host',
  async run(ctx) {
    const failures: string[] = [];
    const kinds = loadJobKinds();
    const now = Date.parse('2026-12-22T10:15:00Z');
    const check = (part: string, label: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part}: ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    let n = 0;
    // One desk: the first job runs, then the others are asked for in one round.
    const round = (hosts: RoomHost[], first: string | null, next: readonly string[]) => {
      const store = fileDeskStore(join(ctx.universeRoot, `desk-${++n}`));
      const used = new Map<string, number>();
      const deps = { nowMs: now, runnerHost: 'runner', alive: () => true, kill: () => {}, launch: () => 1234,
        room: () => hosts.map(h => ({ ...h, free: Math.max(0, h.free - (used.get(h.host) ?? 0)) })) };
      let pr = 0;
      const add = (by: string) => {
        const digit = String(++pr);
        submit(store, kinds, by === 'pregate'
          ? { kind: 'pregate-light', by: 'OP', params: { pr: digit, head: digit.repeat(40) } }
          : { kind: 'cheap-check', by, params: { pr: digit, head: digit.repeat(40), main: 'a'.repeat(40) } }, now);
      };
      if (first) {
        add(first);
        for (const job of dispatchOnce(store, kinds, deps).launched) used.set(job.host!, (used.get(job.host!) ?? 0) + 1);
        if (used.size !== 1) failures.push(`U1: the first ${first} did not start`);
      }
      for (const by of next) add(by);
      const report = dispatchOnce(store, kinds, deps);
      return { started: report.launched.map(job => job.host).sort(), why: [...new Set((report.waiting ?? []).map(job => job.why))] };
    };
    const small: RoomHost = { host: 'srv-a', free: 2, slotCap: 2 }, large: RoomHost = { host: 'srv-big', free: 8, slotCap: 8 };

    // C1: the seats that were measured are used by landing checks, on a large host and on a small one.
    check('C1', 'four landing checks, one large host', round([large], null, Array(4).fill('land-train')).started.length, 4);
    check('C1', 'a second landing check on a small host with a free seat', round([small], 'land-train', ['land-train']).started, ['srv-a']);
    // E1: a comparison by the hand line stays at one per host, also inside one round, and does not hold a landing check back.
    const compare = round([large], null, ['hand-line', 'hand-line']);
    check('E1', 'two comparisons, one host', [compare.started, compare.why], [['srv-big'], ['one hand-line comparison per host']]);
    check('E1', 'a comparison runs, a landing check comes', round([small], 'hand-line', ['land-train']).started, ['srv-a']);
    // E2: the seats are the limit.
    check('E2', 'three landing checks, two seats', round([small], null, Array(3).fill('land-train')).started.length, 2);
    // U1: a full check runs. A large host takes landing checks beside it, a small one keeps the two kinds apart as before.
    check('U1', 'a full check runs on the large host', round([large], 'pregate', ['land-train', 'land-train']).started, ['srv-big', 'srv-big']);
    const apart = round([small], 'pregate', ['land-train']);
    check('U1', 'a full check runs on the small host', [apart.started, apart.why.some(why => why?.includes('hand check running'))], [[], true]);
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
