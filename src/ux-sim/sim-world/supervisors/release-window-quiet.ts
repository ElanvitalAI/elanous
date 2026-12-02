// SIM-WORLD supervisors · RELEASE-WINDOW-QUIET (0.4.5 P1 · SCHEDULE-TIME-MAP.md ALIGN):
// Injects cut T-1h~publish+30m (03:00~06:30), Monday 06:00 pair, night chain + backup + internal-dist,
// and 35~38 simultaneous :00 hourly jobs, then verifies:
//   1) night chain (00:30), backup (02:20), internal-dist (install event), Mon 06:00 -> 07:30/07:45,
//      and :00 stampede offset spreading all match SCHEDULE-TIME-MAP.md;
//   2) trigger-registry suppresses non-exempt crons inside 03:00~06:30 KST while allowing release graphs;
//   3) read failures on either the schedule table or SCHEDULE-TIME-MAP.md fail closed (hold-uncomparable).
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  loadReleaseWindowQuietPolicy,
  verifyScheduleAgainstTimeMap,
  type ScheduleEntry,
} from '../../../loops/release-window-quiet.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const TIME_MAP_FIXTURE = [
  '# SCHEDULE-TIME-MAP — release window quiet alignment',
  '- quiet window: 03:00 ~ 06:30 KST (cut T-1h to publish+30m)',
  '- night chain: 03:00 -> 00:30 (memory-lifecycle -> nightly-condense -> doc-gen)',
  '- backup: 04:20 -> 02:20 (elanous-backup)',
  '- internal dist: publish-internal-dist 04:50 -> 설치 사건 (installed-version.changed)',
  '- Monday 06:00 pair: verify-restore -> 07:30 · buzz-dict-evolve -> 07:45',
  '- hourly :00 stampede (35~38 jobs) -> offset spread',
].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-RELEASE-WINDOW-QUIET',
    title: 'RELEASE-WINDOW-QUIET: moves night chain (00:30), backup (02:20), internal-dist (install event), Mon 06:00 pair (07:30/07:45), spreads 35~38 :00 jobs, guards 03:00~06:30 ticks, and holds fail-closed on read errors',
    async run(ctx) {
      const policy = loadReleaseWindowQuietPolicy(REPO);
      // 35..38 concurrent top-of-hour (:00) jobs varied deterministically by seed 1..5.
      const hourlyCount = 35 + ((ctx.seed - 1) % 4);
      const schedule: ScheduleEntry[] = [
        { id: 'memory-lifecycle', cron: '0 3 * * *' },
        { id: 'knowhow-sweep', cron: '0 3 * * *' },
        { id: 'orphan-pty-observe', cron: '10 3 * * *' },
        { id: 'nightly-condense', cron: '30 3 * * *' },
        { id: 'nightly-docops', cron: '30 3 * * *' },
        { id: 'doc-gen-daily', cron: '40 4 * * *' },
        { id: 'image-bake', cron: '40 3 * * *' },
        { id: 'elanous-backup', cron: '20 4 * * *' },
        { id: 'publish-internal-dist', cron: '50 4 * * *' },
        { id: 'verify-restore', cron: '0 6 * * 1' },
        { id: 'buzz-dict-evolve', cron: '0 6 * * 1' },
        { id: 'release-rocket', cron: '0 4 * * *' },
      ];
      for (let i = 1; i <= hourlyCount; i++) {
        schedule.push({ id: `hourly-s${ctx.seed}-${String(i).padStart(2, '0')}`, cron: '0 * * * *' });
      }

      // 1. Primary alignment & SCHEDULE-TIME-MAP.md parity check.
      const verdict = verifyScheduleAgainstTimeMap({
        scheduleEntries: schedule,
        timeMapText: TIME_MAP_FIXTURE,
        policy,
      });
      if (!verdict.pass || verdict.verdict !== 'pass' || !verdict.aligned) {
        return fail('alignment-failed', `seed ${ctx.seed}: verdict=${verdict.verdict} reason=${verdict.reason} mismatches=${JSON.stringify(verdict.mismatches)}`);
      }
      const byId = new Map(verdict.aligned.entries.map((e) => [e.id, e]));
      if (
        byId.get('memory-lifecycle')?.cron !== '30 0 * * *'
        || byId.get('elanous-backup')?.cron !== '20 2 * * *'
        || byId.get('publish-internal-dist')?.kind !== 'event'
        || byId.get('verify-restore')?.cron !== '30 7 * * 1'
        || byId.get('buzz-dict-evolve')?.cron !== '45 7 * * 1'
        || verdict.aligned.quietWindowViolations.length !== 0
        || verdict.aligned.hourlyZeroCountBefore !== hourlyCount
        || verdict.aligned.hourlyZeroCountAfter !== 0
        || verdict.aligned.maxMinuteBucketAfter > policy.hourlyZeroSpread.maxPerMinute
      ) {
        return fail('alignment-shape', `seed ${ctx.seed}: unexpected aligned result=${JSON.stringify(verdict.aligned)}`);
      }

      // 2. Runtime trigger-registry quiet-window guard during 03:00~06:30 KST.
      const seatDir = join(ctx.universeRoot, `seat-s${ctx.seed}`);
      const stateDir = join(ctx.universeRoot, `state-s${ctx.seed}`);
      mkdirSync(seatDir, { recursive: true });
      const db = openTriggerRegistry(stateDir);
      try {
        const makeDecl = (graphId: string): TriggerDecl => ({
          graphId,
          file: `graphs/triggers/${graphId}.yaml`,
          owner: 'REL',
          cron: '*/5 * * * *',
          goal: { kind: 'file-mtime', path: '{seatState}/ok.md' },
          goalDeadlineMin: 20, // Source: #41245 fixture-only trigger decl metadata.
          maxAttempts: 2, // Source: #41245 fixture-only trigger decl metadata.
          backoffSec: [60],
          cutoverAfter: 0,
          staleAfterMin: 20, // Source: #41245 fixture-only trigger decl metadata.
          timeZone: 'Asia/Seoul',
        });
        const nonExemptId = 'quiet-guard-target';
        registerTrigger(db, makeDecl(nonExemptId));
        registerTrigger(db, makeDecl('release-rocket'));

        // 04:10 KST (inside 03:00~06:30 KST quiet window)
        const quietAt = new Date(Date.UTC(2026, 11, 1, 19, 10 + ctx.seed, 0));
        const fired: string[] = [];
        const events = await tickTriggers(db, {
          now: () => quietAt,
          runGraph: async (d, _input, runId) => {
            fired.push(d.graphId);
            return { status: 'done', runId };
          },
          postCard: async () => 'card#sim',
          scheduleAction: async () => {},
          vars: { seatState: seatDir, stateRoot: stateDir },
          quietWindowPolicy: policy,
        });
        if (JSON.stringify(fired) !== JSON.stringify(['release-rocket'])) {
          return fail('quiet-guard-fired', `seed ${ctx.seed}: fired=${JSON.stringify(fired)} want ["release-rocket"]`);
        }
        if (!events.some((e) => e.graphId === nonExemptId && e.event === 'quiet-window-skipped')) {
          return fail('quiet-guard-event', `seed ${ctx.seed}: missing quiet-window-skipped event`);
        }
      } finally {
        db.close();
      }

      // 3. Failure paths (fail-closed): schedule read failure and time-map read failure both hold PASS.
      const schedErr = verifyScheduleAgainstTimeMap({
        scheduleEntries: null,
        scheduleReadError: 'injected-schedule-io-error',
        timeMapText: TIME_MAP_FIXTURE,
        policy,
      });
      if (schedErr.pass || schedErr.verdict !== 'hold-uncomparable') {
        return fail('sched-read-fail-open', `seed ${ctx.seed}: expected hold-uncomparable on schedule read fail, got ${JSON.stringify(schedErr)}`);
      }
      const mapErr = verifyScheduleAgainstTimeMap({
        scheduleEntries: schedule,
        timeMapText: null,
        timeMapReadError: 'injected-map-io-error',
        policy,
      });
      if (mapErr.pass || mapErr.verdict !== 'hold-uncomparable') {
        return fail('map-read-fail-open', `seed ${ctx.seed}: expected hold-uncomparable on map read fail, got ${JSON.stringify(mapErr)}`);
      }

      ctx.recorder.event('sup:release-window-quiet', {
        seed: ctx.seed,
        hourlyCount,
        hourlyZeroAfter: verdict.aligned.hourlyZeroCountAfter,
        maxMinuteBucketAfter: verdict.aligned.maxMinuteBucketAfter,
        moves: verdict.aligned.moves.length,
        eventConversions: verdict.aligned.eventConversions.length,
        schedErrVerdict: schedErr.verdict,
        mapErrVerdict: mapErr.verdict,
      });
      return { ok: true };
    },
  },
];
