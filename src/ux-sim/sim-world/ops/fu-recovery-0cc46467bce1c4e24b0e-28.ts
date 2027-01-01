import { catchTick } from '../../../kit/director-catch/live.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { mainStatus, recordFastMain } from '../../../land-graph/train/main-status.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-0CC46467BCE1C4E24B0E-28',
  title: 'Director clears stale main after verification finishes across a fast landing',
  async run(ctx) {
    const root = ctx.universeRoot;
    const base = 'a'.repeat(40), landed = 'b'.repeat(40);
    let tip = base, now = new Date('2026-12-21T09:57:00Z');
    const clock = () => now;
    const wakes: string[] = [];
    // This incident's own wakes: with time moving on, the same round may wake another loop for a stop of its own.
    const wakeCount = () => wakes.filter(graph => graph === 'silence-watch-agent').length;
    const stale = () => {
      const { result } = catchTick(root, +now, {
        git: args => ({ status: 0, stderr: '', // Landings are plenty here: the rate has a wake of its own, and its target moves.
          stdout: args[0] === 'rev-parse' ? tip : '100000' }),
        hosts: () => ['left', 'right'], decisions: [], snapshot: { at: +now, count: 1 },
        door: () => ({ rc: 0, out: '' }),
        surgery: { wake: graph => { wakes.push(graph); return true; }, value: () => 'not expected', repair: cell => cell.id },
      });
      ctx.recorder.event('director.main', { tip, active: result.active, wakes: wakes.length });
      return result.active.includes('Main status stale:main');
    };
    if (!stale() || wakes[0] !== 'silence-watch-agent' || wakeCount() !== 1)
      return simWorldFailure('Missing wake of the watch that checks main again for unverified main');
    if (!stale() || wakeCount() !== 1)
      return simWorldFailure('Repeated observation dispatched another wake');

    const gate = mainRatchetGate(root, () => tip, async () => [], undefined, undefined, undefined, clock);
    let rechecks = 0;
    await refreshMain(root, {
      gate, clock, ready: () => true,
      async check(head) {
        ctx.recorder.event('main.check', { head });
        tip = landed;
        now = new Date('2026-12-21T10:01:00Z');
        return { rc: 0, out: '' };
      },
    }, undefined, () => { rechecks++; });
    const measured = mainStatus(root, now, tip);
    if (measured.row?.head !== base || measured.row.status !== 'green')
      return simWorldFailure('Moving main discarded or misattributed the completed GREEN');
    if (measured.status !== 'stale' || !measured.movedGreen || stale() || rechecks !== 1)
      return simWorldFailure('Unlinked tip was not stale and immediately queued for recheck without an alert');
    recordFastMain(root, landed, base);
    if (mainStatus(root, now, tip).status !== 'green-at-ancestor' || stale() || wakeCount() !== 1)
      return simWorldFailure('Confirmed fast landing did not clear the stale incident');
    // WATCH closes a healed episode only after its five-minute remeasurement deadline.
    now = new Date('2026-12-21T10:02:00Z');
    if (stale()) return simWorldFailure('Linked tip was not healthy at the healing deadline');
    tip = 'c'.repeat(40);
    if (mainStatus(root, now, tip).status !== 'stale' || stale() || wakeCount() !== 1)
      return simWorldFailure('A subsequent unverified landing was not stale during the alert grace period');
    now = new Date('2026-12-21T10:22:00Z');
    const overdueActive = stale();
    if (!overdueActive || wakeCount() !== 2)
      return simWorldFailure(`An overdue unverified landing did not reopen the incident: active=${overdueActive} wakes=${wakes.join()} status=${JSON.stringify(mainStatus(root, now, tip))}`);
    return { ok: true };
  },
}];
