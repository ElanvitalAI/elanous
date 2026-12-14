// DR-SEAT-WRITE-WRAPPER — after the lease moves, a seat left on the former headquarters
// writes mail through the current holder's `.hq-bin/eln` wrapper. The former ledger stays empty.
// Expected hosts and the rejection count are literals in this file, not values read back.
import { join } from 'node:path';
import { hqLease, type HqDeps } from '../../../hq/hq.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import { writeSeatLedger, type SeatLedger, type SeatWriteApplied } from '../../../hq/seat-write-wrapper.js';
import type { SimWorldScenario } from '../types.js';

const NOW = 1_700_000_000;
const AT = '2026-12-13T00:00:00.000Z';
const FORMER = 'office-hq';
const HOLDER = 'cloud-hq';
const MAIL = 'lease moved — the seat mail follows the holder';

function hostDeps(root: string, name: string, store: ReturnType<typeof fileLeaseStore>): HqDeps {
  return {
    config: { hostName: name, arbiter: 'arbiter-test', standby: 'standby-test', ttlSeconds: 1500 },
    store, now: () => NOW, hostPath: join(root, `${name}.host`),
    localPath: join(root, `${name}.local.json`), seenPath: join(root, `${name}.seen`), log: () => {},
  };
}

function ledgerOf(host: string): { ledger: SeatLedger; rows: SeatWriteApplied[] } {
  const rows: SeatWriteApplied[] = [];
  return {
    rows,
    ledger: {
      host,
      apply(write, at) {
        const row = { kind: write.kind, seat: write.seat, body: write.body, at, host };
        rows.push(row);
        return row;
      },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DR-SEAT-WRITE-WRAPPER',
    title: 'After a lease transfer a former headquarters seat write goes to the current holder',
    async run(ctx) {
      const root = ctx.universeRoot;
      const store = fileLeaseStore(join(root, 'arbiter', 'lease.json'), () => NOW);
      const former = hostDeps(root, FORMER, store);
      const current = hostDeps(root, HOLDER, store);
      if (!hqLease('acquire', former).ok) return { ok: false, reason: 'lease-setup', diff: 'former acquire failed' };
      if (!hqLease('release', former, { expectedHolder: FORMER, expectedGeneration: 1 }).ok) return { ok: false, reason: 'lease-setup', diff: 'former release failed' };
      if (!hqLease('acquire', current).ok) return { ok: false, reason: 'lease-setup', diff: 'current acquire failed' };

      const hqLedger = ledgerOf(HOLDER);
      const staleLedger = ledgerOf(FORMER);
      const write = { kind: 'mail' as const, seat: 'OP', body: MAIL };
      const routed = writeSeatLedger({
        host: FORMER, write, stateRoot: join(root, 'office'), hq: former, ledger: hqLedger.ledger, now: () => AT,
      });
      const stale = writeSeatLedger({
        host: FORMER, write, stateRoot: join(root, 'office'), hq: former, ledger: staleLedger.ledger, now: () => AT,
      });
      const valid = writeSeatLedger({
        host: HOLDER, write, stateRoot: join(root, 'cloud'), hq: current, ledger: hqLedger.ledger, now: () => AT,
      });
      ctx.recorder.event('seat-write', {
        routed: routed.via, rejected: routed.rejected, holder: routed.holder,
        staleRejected: stale.rejected, valid: valid.via, hqRows: hqLedger.rows.length, staleRows: staleLedger.rows.length,
      });
      const diffs: string[] = [];
      if (!routed.ok || routed.rejected !== 0 || routed.via !== 'wrapper' || routed.holder !== HOLDER) {
        diffs.push(`former forward: expected wrapper to ${HOLDER} rejected 0, observed ${routed.via} holder ${routed.holder ?? 'none'} rejected ${routed.rejected}`);
      }
      if (routed.ok && routed.applied.host !== HOLDER) diffs.push(`applied host: expected ${HOLDER}, observed ${routed.applied.host}`);
      if (hqLedger.rows.length !== 2 || hqLedger.rows[0]?.body !== MAIL) diffs.push(`hq ledger: expected 2 rows of the literal mail, observed ${hqLedger.rows.length}`);
      if (stale.rejected !== 1) diffs.push(`stale owner: expected rejected 1, observed ${stale.rejected}`);
      if (stale.ok) diffs.push('stale owner write was accepted');
      if (staleLedger.rows.length !== 0) diffs.push(`former ledger: expected 0 rows, observed ${staleLedger.rows.length}`);
      if (!valid.ok || valid.rejected !== 0 || valid.via !== 'local' || valid.holder !== HOLDER) {
        diffs.push(`current owner: expected local rejected 0, observed ${valid.via} rejected ${valid.rejected}`);
      }
      if (diffs.length > 0) return { ok: false, reason: 'seat-write-route', diff: diffs.join('\n') };
      return { ok: true };
    },
  },
];
