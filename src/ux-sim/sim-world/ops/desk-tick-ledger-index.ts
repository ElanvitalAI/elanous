// TEST-RUN-DESK-TICK-TIMEOUT (OP 12-15 05:2x) — the desk pass reads the RES ledger once per lane set, not once per host.
//
// S: every desk pass (graph gate-desk/tick · `eln job dispatch` · fresh process each minute) reads the guardian's room per lane
//    (kit/stage-slots liveLaneHosts) — each lane host's slot capacity is the latest RES `slot-capacity-policy` row in the ledger.
// C: 12-15 05:01 → the tick died at its 120 s sub-timeout every pass (exit.timeout · last-dispatch.json frozen at 05:01:48 · reap ·
//    gc · launch-zero skipped). Offline CPU profile of the same pass on a copy: latestSlotCapacityPolicy copied ⊕ reversed the whole
//    447k-row (150 MB) ledger per host (`[...events].reverse().find`) — 1.2 s a lane (≈ 3 s a pass with the active-slot fold twice)
//    of ≈ 11 s, under HQ load 60–70 on 18 cores.
// Q: is the ledger walked once for every host of every lane, with the same answers?
// A: a synthetic ledger (RES ⊕ non-RES rows · a host re-capped late · a host never capped · two kinds) is wrapped so each walk of
//    it is counted: 30 hosts × 2 lanes of lookups = 1 walk for the capacity index and 1 for the active-slot fold, and every answer
//    equals the naive «latest RES row» reference. A new ledger array (the file grew) gets its own index; a mutable array that gets
//    a row pushed (r1) or a row replaced in place at the same length (r2) is folded again — only frozen snapshots are memoized.
import { latestSlotCapacityPolicy, slotLeaseRecords, type ResourceLedgerEvent } from '../../../resource-ledger/resource-ledger.js';
import { activeHostSlots } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

/** A ledger array whose every full walk (for…of · spread · reverse copy) is counted. */
export function countedLedger(rows: ResourceLedgerEvent[]): { events: readonly ResourceLedgerEvent[]; walks: () => number } {
  let walks = 0;
  const base = Object.freeze([...rows]);
  const events = new Proxy(base, {
    get(target, prop, recv) {
      if (prop === Symbol.iterator) { walks++; return target[Symbol.iterator].bind(target); }
      return Reflect.get(target, prop, recv);
    },
  }) as readonly ResourceLedgerEvent[];
  return { events, walks: () => walks };
}

/** Pure: a synthetic RES ledger — `hosts` hosts, `filler` unrelated rows, late re-caps for every third host, a non-RES row that
 *  must never win, one host never capped. */
export function syntheticLedger(hosts: readonly string[], filler: number, random: () => number): ResourceLedgerEvent[] {
  const at = '2026-12-15T05:00:00.000Z';
  const rows: ResourceLedgerEvent[] = [];
  const cap = (host: string, capacity: number, writer = 'RES', kind: 'host' | 'gate-slot' = 'host') =>
    rows.push({ event: 'slot-capacity-policy', at, writer, policy: { kind, host, capacity } } as unknown as ResourceLedgerEvent);
  hosts.forEach((h, i) => { if (i !== hosts.length - 1) cap(h, 1 + (i % 4)); });
  for (let i = 0; i < filler; i++) rows.push({ event: 'world-actor', at, by: 'loop:guardian/lease', actor: { id: `host:${hosts[Math.floor(random() * hosts.length)]}`, kind: 'host', mode: 'owner', meta: { load1: i % 7 } } } as unknown as ResourceLedgerEvent);
  hosts.forEach((h, i) => { if (i % 3 === 0 && i !== hosts.length - 1) cap(h, 10 + i); });
  cap(hosts[1]!, 99, 'OP'); // a non-RES writer never sets a cap
  cap(hosts[2]!, 77, 'RES', 'gate-slot'); // another kind never answers a host-kind lookup
  return rows;
}

/** Pure: the naive reference — the last RES row of the kind for the host. */
export function naiveCap(rows: readonly ResourceLedgerEvent[], kind: string, host: string): number | null {
  let out: number | null = null;
  for (const e of rows as ReadonlyArray<{ event: string; writer?: string; policy?: { kind: string; host: string; capacity: number } }>)
    if (e.event === 'slot-capacity-policy' && e.writer === 'RES' && e.policy?.kind === kind && e.policy.host === host) out = e.policy.capacity;
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TEST-RUN-DESK-TICK-TIMEOUT',
    title: 'A desk pass walks the RES ledger once for every lane host (capacity index ⊕ active-slot fold) with the same answers',
    async run(ctx) {
      const hosts = Array.from({ length: 30 }, (_, i) => `host-${String(i).padStart(2, '0')}`);
      const rows = syntheticLedger(hosts, 20_000 + Math.floor(ctx.random() * 5_000), ctx.random);
      const ledger = countedLedger(rows);

      ctx.recorder.step('capacity-index-one-walk');
      for (const lane of ['test-run', 'pregate']) {
        for (const h of hosts) {
          const got = latestSlotCapacityPolicy(ledger.events, 'host', h)?.capacity ?? null;
          const want = naiveCap(rows, 'host', h);
          if (got !== want) return fail('cap-mismatch', `${lane} ${h}: index ${got} · reference ${want}`);
        }
      }
      if (ledger.walks() !== 1) return fail('ledger-walks', `capacity lookups for 30 hosts × 2 lanes walked the ledger ${ledger.walks()} times (want 1)`);

      ctx.recorder.step('active-slot-fold-once');
      let folds = 0;
      const records = (e: readonly ResourceLedgerEvent[]) => { folds++; return slotLeaseRecords(e); };
      for (let lane = 0; lane < 2; lane++) activeHostSlots(ledger.events, records);
      if (folds !== 1) return fail('active-folds', `active-slot fold ran ${folds} times for 2 lanes (want 1)`);

      ctx.recorder.step('grown-ledger-new-index');
      const grown = countedLedger([...rows, { event: 'slot-capacity-policy', at: '2026-12-15T05:30:00.000Z', writer: 'RES', policy: { kind: 'host', host: hosts.at(-1)!, capacity: 3 } } as unknown as ResourceLedgerEvent]);
      const late = latestSlotCapacityPolicy(grown.events, 'host', hosts.at(-1)!)?.capacity ?? null;
      if (late !== 3) return fail('stale-index', `a grown ledger answered ${late} for the newly capped host (want 3)`);
      if ((latestSlotCapacityPolicy(ledger.events, 'host', hosts.at(-1)!)?.capacity ?? null) !== null) return fail('index-leak', 'the old array saw the grown ledger row');

      // r1 (#46536): a caller's own (unfrozen) array that gets a row pushed in place — same identity, new answer.
      ctx.recorder.step('same-array-push-new-policy');
      const own: ResourceLedgerEvent[] = [...rows];
      const before = latestSlotCapacityPolicy(own, 'host', hosts[0]!)?.capacity ?? null;
      own.push({ event: 'slot-capacity-policy', at: '2026-12-15T05:40:00.000Z', writer: 'RES', policy: { kind: 'host', host: hosts[0]!, capacity: before === 42 ? 43 : 42 } } as unknown as ResourceLedgerEvent);
      const after = latestSlotCapacityPolicy(own, 'host', hosts[0]!)?.capacity ?? null;
      if (after !== naiveCap(own, 'host', hosts[0]!)) return fail('push-stale', `after a push onto the same array the cap read ${after} (reference ${naiveCap(own, 'host', hosts[0]!)} · before ${before})`);
      let refolds = 0;
      const recount = (e: readonly ResourceLedgerEvent[]) => { refolds++; return slotLeaseRecords(e); };
      activeHostSlots(own, recount);
      own.push({ event: 'world-actor', at: '2026-12-15T05:41:00.000Z', by: 'loop:guardian/lease', actor: { id: 'host:x', kind: 'host', mode: 'owner', meta: {} } } as unknown as ResourceLedgerEvent);
      activeHostSlots(own, recount);
      if (refolds !== 2) return fail('push-stale-active', `the active-slot fold ran ${refolds} times across a push onto the same array (want 2)`);

      // r2 (#46536): same array · same length · the latest RES row for a host replaced in place (length and last row unchanged).
      ctx.recorder.step('same-length-replace-new-policy');
      const latestAt = own.reduce((at, e, i) => { const x = e as unknown as { event: string; writer?: string; policy?: { kind: string; host: string } }; return x.event === 'slot-capacity-policy' && x.writer === 'RES' && x.policy?.kind === 'host' && x.policy.host === hosts[3]! ? i : at; }, -1);
      if (latestAt < 0 || latestAt === own.length - 1) return fail('fixture', `no middle RES row for ${hosts[3]} (at ${latestAt})`);
      latestSlotCapacityPolicy(own, 'host', hosts[3]!);
      const lengthBefore = own.length;
      own[latestAt] = { event: 'slot-capacity-policy', at: '2026-12-15T05:42:00.000Z', writer: 'RES', policy: { kind: 'host', host: hosts[3]!, capacity: 55 } } as unknown as ResourceLedgerEvent;
      const replaced = latestSlotCapacityPolicy(own, 'host', hosts[3]!)?.capacity ?? null;
      if (own.length !== lengthBefore || replaced !== 55) return fail('replace-stale', `after an in-place replace at the same length the cap read ${replaced} (want 55)`);
      const foldsBefore = refolds;
      activeHostSlots(own, recount);
      if (refolds !== foldsBefore + 1) return fail('replace-stale-active', 'a mutable array was not refolded after an in-place replace');
      return { ok: true };
    },
  },
];
