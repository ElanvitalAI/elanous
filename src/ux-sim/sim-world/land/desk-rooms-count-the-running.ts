// DESK-ROOMS-COUNT-THE-RUNNING: the places of the landing checks were set by the number that waits. When 12 of a line took a place the line was shorter and the
// next look took places away again (28 -> 26 at 21:40 on 12-24, with 26 checks running). A place in use is a place needed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { queueSignals } from '../../../kit/stage-slots/queues.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// not-policy: the simulated line of one evening: 40 checks, a ceiling of 28
const CEILING = 28, LINE = [[0, 40], [28, 12], [28, 3], [28, 0], [9, 0], [0, 0]] as const, WANT = [28, 28, 28, 28, 9, 1];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESK-ROOMS-COUNT-THE-RUNNING', title: 'A check that takes a place does not take a place away',
  async run(ctx) {
    const now = Date.parse('2026-12-24T12:40:00Z'), live = liveStageSlotsPolicy();
    const policy = { ...live, stages: { ...live.stages, 'cheap-check': { ...live.stages['cheap-check']!, ceiling: CEILING } } };
    let prev: unknown = null; const got: number[] = [], running: (number | undefined)[] = [];
    for (const [i, [run, wait]] of LINE.entries()) {
      const root = join(ctx.universeRoot, `look-${ctx.seed}-${i}`), jobs = join(deskRoot(root), 'jobs'), at = new Date(now + i * 60_000).toISOString(); // not-policy: one look a minute
      mkdirSync(jobs, { recursive: true });
      const put = (kind: string, status: string, n: number) => { for (let k = 0; k < n; k++) { const key = `${kind}-${status}-${k}`;
        writeFileSync(join(jobs, `${key}.json`), JSON.stringify({ schema: 'gate-desk/1', key, kind, by: 'land-train', params: {}, status, attempt: 1, submittedAt: at, queuedAt: at, updatedAt: at, timeoutMin: 30 })); } }; // not-policy: a fixture job
      put('cheap-check', 'running', run); put('cheap-check', 'queued', wait); put('pregate', 'running', 5); // not-policy: another kind on the same desk is not counted
      const rows = queueSignals(root, now + i * 60_000, policy, prev); running.push((rows.find(r => r.stage === 'cheap-check') as { running?: number } | undefined)?.running); // not-policy: one look a minute
      const tick = stageSlotsTick({ now: now + i * 60_000, policy, signalRows: rows, prev: prev as never, hosts: [], ghShareLeft: null, fleetRoom: 0 }); // not-policy: no fleet in this scene
      prev = tick.snapshot; got.push((tick.snapshot.stages['cheap-check'] as { cap: number }).cap);
    }
    ctx.recorder.event('desk-rooms-count-the-running', { got, running });
    const bad = LINE.flatMap(([run, wait], i) => got[i] === WANT[i] && running[i] === run ? [] : [`${run} running, ${wait} waiting: want ${WANT[i]} places, got ${got[i]} (saw ${running[i]} running)`]);
    return bad.length ? simWorldFailure('places', bad.join(' | ')) : { ok: true };
  },
}];
