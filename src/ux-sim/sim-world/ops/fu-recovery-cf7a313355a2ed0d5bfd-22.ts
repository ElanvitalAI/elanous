// FU-RECOVERY-CF7A313355A2ED0D5BFD-22 — Capacity council heartbeat keeps last-tick fresh between meetings
// Failure: FED-AUDITOR filed «Organ tick stale · stage-capacity/council/last-tick.json · last=2026-12-21T06:44:34.180Z».
// Cause: the trigger wakes hourly (period 60 min × periods 2 = 120 min watch) but a meeting is ~2 h, and last-tick.json was only
// rewritten when a meeting was held — a skipped wake left its mtime to age past the watch threshold while the organ was alive.
// The scene drives the REAL capacity-council gather node against a fake state root and reads the file the watcher reads.
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCapacityCouncil, councilHomeOf } from '../../../kit/stage-capacity/council-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000;
const MEETING_AT = '2026-12-21T06:44:34.180Z'; // the reported failure's last meeting

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-CF7A313355A2ED0D5BFD-22',
    title: 'Capacity council heartbeat keeps last-tick fresh between meetings',
    async run(ctx) {
      const root = ctx.universeRoot;
      const home = councilHomeOf(root);
      const file = join(home, 'last-tick.json');
      mkdirSync(home, { recursive: true });
      const meetingMs = Date.parse(MEETING_AT);
      writeFileSync(file, JSON.stringify({ at: MEETING_AT, line: 'prior meeting' }));
      utimesSync(file, meetingMs / 1000, meetingMs / 1000);

      let nowMs = meetingMs;
      const base = { idleWithWork: null, landsPerHour: 50, pregateWaiting: 0, pregateRoom: null };
      const io = { now: () => nowMs, landTarget: () => 10, doctorBase: () => base };
      const gather = () => runCapacityCouncil({ nodeInput: { operation: 'gather' }, input: { vars: { stateRoot: root } }, outputs: {} }, io);
      const mtimeMs = () => statSync(file).mtimeMs;
      const saved = () => (JSON.parse(readFileSync(file, 'utf8')) as { at: string }).at;

      // 1. Hourly wake 39 min after the meeting: not due, yet the file reads alive.
      nowMs = Date.parse('2026-12-21T07:23:00Z');
      const first = await gather();
      if (first.due !== 0) return simWorldFailure('Meeting held 39 min after the last one', JSON.stringify(first));
      if (Math.abs(mtimeMs() - Date.parse('2026-12-21T07:23:00Z')) > 1)
        return simWorldFailure('Skipped wake did not refresh last-tick.json', 'mtime ' + new Date(mtimeMs()).toISOString());

      // 2. Second skipped wake (99 min after the meeting): fresh at the 08:23 wake, 52 min old at 09:15 — inside the 120 min watch.
      nowMs = Date.parse('2026-12-21T08:23:00Z');
      const second = await gather();
      if (second.due !== 0) return simWorldFailure('Meeting held 99 min after the last one', JSON.stringify(second));
      const watchedAt = Date.parse('2026-12-21T09:15:00Z');
      if (watchedAt - mtimeMs() > 120 * MIN)
        return simWorldFailure('Organ tick stale between meetings', 'age ' + Math.round((watchedAt - mtimeMs()) / MIN) + ' min');

      // 3. The heartbeat is not a meeting: the recorded meeting time is unchanged, so the next wake still convenes.
      if (saved() !== MEETING_AT) return simWorldFailure('Heartbeat rewrote the meeting time', saved());
      nowMs = Date.parse('2026-12-21T09:23:00Z');
      const third = await gather();
      if (third.due !== 1) return simWorldFailure('Overdue meeting was not convened', JSON.stringify(third));

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3 });
      return { ok: true };
    },
  },
];
