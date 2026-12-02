// SIM-WORLD supervisors · MEM-HUMAN-ORIGIN-RETENTION-POLICY (0.4.12 P2):
// Verifies across seeds 1-5 & both engines (legacy + graph):
//   1) Declarative policy YAML enforces non-recall long-term retention (> raw 7d signal window)
//   2) Expired human-origin utterances archive to human_origin_archive while non-human signals drop
//   3) Recall store (events + events_fts) remains at 0 rows and archive expires past retention window
import {
  listHumanOriginArchive,
  loadHumanOriginRetentionPolicy,
  openSurfaceEventsDb,
  pruneStaleEvents,
  recordEvent,
} from '../../../domains/surface-events.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMemHumanOriginRetention(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const policy = loadHumanOriginRetentionPolicy();
  if (policy.recallable !== false || policy.humanOriginRetentionDays <= policy.rawSignalRetentionDays) {
    return fail('invalid-retention-policy', policy);
  }

  const baseMs = Date.UTC(2026, 11, 1, ctx.seed, 0, 0);
  const dayMs = 86_400_000;
  const oldTs = new Date(baseMs - (policy.rawSignalRetentionDays + 2) * dayMs).toISOString();
  const nowTs = new Date(baseMs).toISOString();
  const farFutureTs = new Date(baseMs + (policy.humanOriginRetentionDays + 5) * dayMs).toISOString();

  const db = openSurfaceEventsDb(':memory:');
  try {
    const humanId = recordEvent(db, {
      surface: 'ext:claude-code',
      direction: 'inbound',
      kind: 'utterance',
      text: `human utterance seed-${ctx.seed}`,
      refs: JSON.stringify({ utteranceOrigin: 'human', seed: ctx.seed }),
      ts: oldTs,
    });
    recordEvent(db, {
      surface: 'ext:tui-observe',
      direction: 'inbound',
      kind: 'frame',
      text: `tui frame seed-${ctx.seed}`,
      ts: oldTs,
    });

    pruneStaleEvents(db, { nowExpr: nowTs, retentionPolicy: policy });

    const signalsLeft = (db.prepare('SELECT COUNT(*) AS n FROM signals').get() as { n: number }).n;
    const eventsLeft = (db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
    const ftsLeft = (db.prepare('SELECT COUNT(*) AS n FROM events_fts').get() as { n: number }).n;
    const archived = listHumanOriginArchive(db);

    if (signalsLeft !== 0 || eventsLeft !== 0 || ftsLeft !== 0) {
      return fail('non-recall-or-signal-prune-violation', { signalsLeft, eventsLeft, ftsLeft });
    }
    if (archived.length !== 1 || archived[0]?.id !== humanId) {
      return fail('human-origin-archive-mismatch', { archived, humanId });
    }

    pruneStaleEvents(db, { nowExpr: farFutureTs, retentionPolicy: policy });
    const afterLongTerm = listHumanOriginArchive(db);
    if (afterLongTerm.length !== 0) {
      return fail('long-term-archive-did-not-expire', afterLongTerm);
    }

    return { ok: true };
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MEM-HUMAN-ORIGIN-RETENTION-POLICY',
    title: 'Human-origin utterances archive out of signals before 7d expiry into non-recall human_origin_archive for long-term retention',
    run: runMemHumanOriginRetention,
  },
];
