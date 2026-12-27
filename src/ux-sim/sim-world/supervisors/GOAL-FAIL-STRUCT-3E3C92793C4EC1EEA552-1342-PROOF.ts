// FAIL-STRUCT-3E3C92793C4EC1EEA552-1342 — replay the exact webchat-host-seoul-1 outage evidence 265 times.
// Evidence row: fixed downSince 2026-12-16T20:35:53.985Z, count 265, net-unreachable, last classAt 2026-12-22T03:09:35.884Z.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, recordFailure, requestHostHeal } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'webchat-host-seoul-1';
const DOWN_SINCE = '2026-12-16T20:35:53.985Z';
const downAt = Date.parse(DOWN_SINCE);
const TICKS = 265;
const LAST_AT = '2026-12-22T03:09:35.884Z';
const OBSERVATION_SPAN_MS = Date.parse(LAST_AT) - downAt;

/** The repeated guardian observation for the same frozen host outage. */
function agingAt(tick: number): { host: string; downSince: string; downMin: number; class: string; alt: null; classAt: string; owner: string; action: string; red: boolean } {
  const at = downAt + Math.round(OBSERVATION_SPAN_MS * tick / (TICKS - 1));
  const now = downAt + Math.round(OBSERVATION_SPAN_MS * (tick + 1) / TICKS);
  return { host: HOST, downSince: DOWN_SINCE, downMin: Math.round((now - downAt) / 60_000),
    class: 'net-unreachable', alt: null, classAt: new Date(at).toISOString(), owner: 'GUARDIAN',
    action: 'no route / name — the alias does not resolve or routes nowhere: fix the ssh alias in the onboard door or retire the row',
    red: true };
}

export const simWorldScenarios = [{
  id: 'GOAL-FAIL-STRUCT-3E3C92793C4EC1EEA552-1342-PROOF',
  title: 'Repeated webchat host transport observations stay one incident',
  async run(ctx: { universeRoot: string; recorder: { event(kind: string, data: Record<string, unknown>): void } }) {
    const root = ctx.universeRoot;
    const ids = new Set<string>();
    for (let tick = 0; tick < TICKS; tick++) {
      const aging = agingAt(tick);
      ids.add(requestHostHeal(root, downAt + (tick + 1) * 60_000, HOST, JSON.stringify(aging), aging.downSince));
    }
    const rows = failures(root);
    const distinct = new Set(rows.map(r => r.id));
    const checks: Record<string, boolean> = {
      oneRow: rows.length === 1 && distinct.size === 1 && ids.size === 1,
      countOne: rows[0]?.count === 1,
      line: rows[0]?.line === 'Host transport failure',
      ref: rows[0]?.ref === HOST,
      fence: rows[0]?.transportDownAt === downAt,
      routedOnce: rows[0]?.owner === 'HEAL' && rows[0]?.status === 'routed',
    };

    // E1: with the transition fence disabled, the exact same 265 observations recreate the original count=265 defect.
    const uncheckedRoot = join(root, 'fence-off');
    for (let tick = 0; tick < TICKS; tick++) {
      const aging = agingAt(tick);
      recordFailure('Host transport failure', { kind: 'host', ref: HOST, by: 'HOST-LIVENESS', evidence: JSON.stringify(aging) },
        uncheckedRoot, downAt + (tick + 1) * 60_000);
    }
    const unchecked = failures(uncheckedRoot);
    checks.e1Red = unchecked.length === 1 && unchecked[0]?.count === TICKS && unchecked[0]?.transportDownAt === undefined;

    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const healMail = store.list('HEAL');
      checks.mailedOnce = healMail.length === 1;
      ctx.recorder.event('webchat-transport-repeat', { checks, host: HOST, downSince: DOWN_SINCE, ticks: TICKS,
        lastAt: LAST_AT, healMail: healMail.length });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: Object.values(checks).filter(Boolean).length, hints: 0 });
      const failed = Object.keys(checks).filter(k => !checks[k]);
      return failed.length ? simWorldFailure('webchat transport fence ' + failed.join(', '),
        `FAIL-STRUCT-3E3C92793C4EC1EEA552-1342: expected one routed row count 1 after ${TICKS} observations; got ${JSON.stringify({ rows: rows.length, count: rows[0]?.count, uncheckedCount: unchecked[0]?.count, failed })}`)
        : { ok: true };
    } finally { store.close(); }
  },
}] satisfies readonly SimWorldScenario[];
