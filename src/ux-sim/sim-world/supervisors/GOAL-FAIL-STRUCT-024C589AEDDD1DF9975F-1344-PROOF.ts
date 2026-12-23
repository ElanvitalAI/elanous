// FAIL-STRUCT-024C589AEDDD1DF9975F-1344 — the hq-drill-20261220 frozen outage never re-counts «Host transport failure».
// Cell evidence row: hq-drill-20261220 · kind host · count 265 · downSince frozen at 2026-12-19T21:35:55.678Z ·
// class net-unreachable · last observation classAt 2026-12-22T03:03:42.635Z — the guardian tick re-reported the
// same outage for two days. The down-transition fence (transportDownAt, #50406) makes every later observation of
// the same outage return the open row's id without counting it; removing the fence (E1) replays the count to 265.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, recordFailure, requestHostHeal } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'hq-drill-20261220';
const DOWN_SINCE = '2026-12-19T21:35:55.678Z';
const downAt = Date.parse(DOWN_SINCE);
// 265 supervision ticks over one frozen outage — the cell's recorded count at the 10-minute live cadence.
const TICKS = 265; // 출처: #1344 — 칸 FAIL-STRUCT-024C589AEDDD1DF9975F-1344 재발 실패의 기록 count(정책 상수 아님)
const ACTION = 'no route / name — the alias does not resolve or routes nowhere: fix the ssh alias in the onboard door or retire the row';

/** The guardian tick's downAging row for the frozen outage, as the live loop hands it to requestHostHeal. */
function agingAt(tick: number): { host: string; downSince: string; downMin: number; class: string; alt: null; classAt: string; owner: string; action: string; red: boolean } {
  const at = downAt + tick * 10 * 60_000;
  const now = downAt + (tick + 1) * 60_000;
  return { host: HOST, downSince: DOWN_SINCE, downMin: Math.round((now - downAt) / 60_000),
    class: 'net-unreachable', alt: null, classAt: new Date(at).toISOString(), owner: 'GUARDIAN', action: ACTION, red: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-024C589AEDDD1DF9975F-1344-PROOF',
    title: 'The hq-drill-20261220 frozen outage counts once — later observations never re-count Host transport failure',
    async run(ctx) {
      const root = ctx.universeRoot;

      // Phase 1 — the recorded incident: 265 guardian observations of one frozen outage through the live intake.
      const ids = new Set<string>();
      for (let tick = 0; tick < TICKS; tick++) {
        const aging = agingAt(tick);
        ids.add(requestHostHeal(root, downAt + (tick + 1) * 60_000, HOST, JSON.stringify(aging), aging.downSince));
      }
      const rows = failures(root);
      const journal = () => readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8');
      const stable = journal();
      const checks: Record<string, boolean> = {
        oneRow: rows.length === 1 && new Set(rows.map(r => r.id)).size === 1 && ids.size === 1,
        countOne: rows[0]?.count === 1,
        line: rows[0]?.line === 'Host transport failure',
        ref: rows[0]?.ref === HOST,
        fence: rows[0]?.transportDownAt === downAt,
        routedOnce: rows[0]?.owner === 'HEAL' && rows[0]?.status === 'routed',
        journalFrozen: journal() === stable,
      };

      // Phase 2 — E1 pinned (repair disabled): the pre-fence occurrence intake replaying the same 265 observations
      // re-counts every one — the original repeated failure the cell records.
      const uncheckedRoot = join(root, 'fence-off');
      for (let tick = 0; tick < TICKS; tick++) {
        const aging = agingAt(tick);
        recordFailure('Host transport failure', { kind: 'host', ref: HOST, by: 'HOST-LIVENESS', evidence: JSON.stringify(aging) },
          uncheckedRoot, downAt + (tick + 1) * 60_000);
      }
      const unchecked = failures(uncheckedRoot);
      checks.e1Red = unchecked.length === 1 && unchecked[0]?.count === TICKS && unchecked[0]?.transportDownAt === undefined;

      // The HEAL mail arrives once, not 265 times.
      const store = openMsgStore(join(root, 'msg', 'messages.db'));
      try {
        const healMail = store.list('HEAL');
        checks.mailedOnce = healMail.length === 1;
        ctx.recorder.event('transport-frozen-1344', { checks, lastClassAt: agingAt(TICKS - 1).classAt, healMail: healMail.length });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: Object.values(checks).filter(Boolean).length, hints: 0 });
        const failed = Object.keys(checks).filter(k => !checks[k]);
        return failed.length ? simWorldFailure('frozen-outage fence ' + failed.join(', '),
          `GOAL-FAIL-STRUCT-024C589AEDDD1DF9975F-1344-PROOF: expected 1 row count 1 after ${TICKS} frozen-outage ticks, got ${JSON.stringify({ rows: rows.length, count: rows[0]?.count, uncheckedCount: unchecked[0]?.count, failed })}`)
          : { ok: true };
      } finally { store.close(); }
    },
  },
];
