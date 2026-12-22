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
    const reports: string[] = [];
    const stale = () => {
      const { result } = catchTick(root, +now, {
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? tip : '25' }),
        hosts: () => ['left', 'right'], decisions: [], snapshot: { at: +now, count: 1 },
        door(args) {
          if (args[0] === 'fail' && args[2] === 'Main status stale') reports.push(args.slice(1, 7).join(' '));
          return { rc: 0, out: '' };
        },
      });
      ctx.recorder.event('director.main', { tip, active: result.active, reports: reports.length });
      return result.active.includes('Main status stale:main');
    };
    if (!stale() || reports[0] !== 'submit Main status stale --kind loop --ref main')
      return simWorldFailure('Missing RECOVERY loop report for unverified main');

    const gate = mainRatchetGate(root, () => tip, async () => [], undefined, undefined, undefined, clock);
    await refreshMain(root, {
      gate, clock, ready: () => true,
      async check(head) {
        ctx.recorder.event('main.check', { head });
        tip = landed;
        now = new Date('2026-12-21T10:01:00Z');
        return { rc: 0, out: '' };
      },
    });
    const measured = mainStatus(root, now, tip);
    if (measured.row?.head !== base || measured.row.status !== 'green')
      return simWorldFailure('Moving main discarded or misattributed the completed GREEN');
    if (!stale()) return simWorldFailure('An unlinked tip inherited GREEN');
    recordFastMain(root, landed, base);
    if (mainStatus(root, now, tip).status !== 'green-at-ancestor' || stale() || reports.length !== 1)
      return simWorldFailure('Confirmed fast landing did not clear the stale incident');
    tip = 'c'.repeat(40);
    if (!stale() || reports.slice(1).length !== 1)
      return simWorldFailure('A subsequent unverified landing did not reopen the incident');
    return { ok: true };
  },
}];
