// FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345 — A host down with a frozen downSince never re-counts Host transport failure
// (class net-unreachable · count 265 · downSince frozen — the guardian tick re-reported the same outage for almost two days).
import { join } from 'node:path';
import { failures, recordFailure, requestHostHeal } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'example-unreachable-host';
const DOWN_SINCE = '2026-12-20T08:41:29.966Z';
const downAt = Date.parse(DOWN_SINCE);
// 265 observations spanning the recorded outage, including both endpoints.
const TICKS = 265;
const LAST_AT = '2026-12-22T03:03:42.635Z';
const lastAt = Date.parse(LAST_AT);
const observationAt = (tick: number) => downAt + Math.round((lastAt - downAt) * tick / (TICKS - 1));

/** The guardian tick's downAging row for the frozen outage, as the live loop hands it to requestHostHeal. */
function agingAt(tick: number): { host: string; downSince: string; downMin: number; class: string; alt: string | null; classAt: string; owner: string; action: string; red: boolean } {
  const at = observationAt(tick);
  return { host: HOST, downSince: DOWN_SINCE, downMin: Math.round((at - downAt) / 60_000),
    class: 'net-unreachable', alt: null, classAt: new Date(at).toISOString(), owner: 'GUARDIAN',
    action: 'no route / name — the alias does not resolve or routes nowhere: fix the ssh alias in the onboard door or retire the row',
    red: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345',
    title: 'A host down with a frozen downSince never re-counts Host transport failure',
    async run(ctx) {
      const root = ctx.universeRoot;

      // Phase 1 — the original conditions: 265 guardian ticks, one frozen outage, fresh evidence each tick.
      const ids = new Set<string>();
      for (let tick = 0; tick < TICKS; tick++) {
        const aging = agingAt(tick);
        ids.add(requestHostHeal(root, observationAt(tick), HOST, JSON.stringify(aging), aging.downSince));
      }
      // An unknown downSince must not invent a new outage or increment its count.
      const unknownId = requestHostHeal(root, lastAt, HOST, JSON.stringify(agingAt(TICKS - 1)), null);
      const rows = failures(root);
      const distinct = new Set(rows.map(r => r.id));
      const checks: Record<string, boolean> = {
        oneRow: rows.length === 1 && distinct.size === 1 && ids.size === 1,
        countOne: rows[0]?.count === 1,
        unknownPinned: unknownId === rows[0]?.id && rows[0]?.count === 1 && rows[0]?.transportDownAt === downAt,
        line: rows[0]?.line === 'Host transport failure',
        ref: rows[0]?.ref === HOST,
        fence: rows[0]?.transportDownAt === downAt,
        routedOnce: rows[0]?.owner === 'HEAL' && rows[0]?.status === 'routed',
        start: agingAt(0).classAt === DOWN_SINCE && rows[0]?.submitted === downAt,
        end: agingAt(TICKS - 1).classAt === LAST_AT,
        elapsed: lastAt - downAt === 152_532_669 && agingAt(TICKS - 1).downMin === 2542,
      };

      // Phase 2 — E1 pinned (repair disabled): the pre-fence intake (occurrence without the down-transition fence)
      // replaying the same 265 ticks re-counts every observation — the count grows to 265, the original repeated failure.
      const uncheckedRoot = join(root, 'fence-off');
      for (let tick = 0; tick < TICKS; tick++) {
        const aging = agingAt(tick);
        recordFailure('Host transport failure', { kind: 'host', ref: HOST, by: 'HOST-LIVENESS', evidence: JSON.stringify(aging) },
          uncheckedRoot, observationAt(tick));
      }
      const unchecked = failures(uncheckedRoot);
      checks.e1Red = unchecked.length === 1 && unchecked[0]?.count === TICKS && unchecked[0]?.transportDownAt === undefined;
      checks.uncheckedTimes = unchecked[0]?.submitted === downAt && unchecked[0]?.lastSeen === lastAt;

      // HEAL mail arrives once, not 265 times.
      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try {
        const healMail = store.list('HEAL');
        checks.mailedOnce = healMail.length === 1;
        ctx.recorder.event('transport-frozen', { checks, tickLast: agingAt(TICKS - 1).classAt, lastAt: LAST_AT, healMail: healMail.length });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: Object.values(checks).filter(Boolean).length, hints: 0 });
        const failed = Object.keys(checks).filter(k => !checks[k]);
        return failed.length ? simWorldFailure('frozen-outage fence ' + failed.join(', '),
          `FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345: expected 1 row count 1 after ${TICKS} frozen-outage ticks, got ${JSON.stringify({ rows: rows.length, count: rows[0]?.count, uncheckedCount: unchecked[0]?.count, failed })}`)
          : { ok: true };
      } finally { store.close(); }
    },
  },
];
