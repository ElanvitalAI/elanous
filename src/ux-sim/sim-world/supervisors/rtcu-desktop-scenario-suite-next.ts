import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { desktopAtCut, loadSuite } from '../../../land-graph/desktop-scenario-suite.js';
import { runDesktopDailyRegression, type DailyDeps } from '../../../land-graph/desktop-daily-regression.js';
import { cellDoor, draftContractAtDoor } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';
import { recordedMenu } from '../desktop/desktop-menu-recording.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-DESKTOP-SCENARIO-SUITE-NEXT-PROOF',
  title: 'Daily desktop suite persists failures, deduplicates runs and retries handoff',
  async run(ctx) {
    const suite = loadSuite();
    const facts = suite.os.map((os, i) => ({ host: `fixture-${i}`, tags: [suite.hosts[os]!], health: 'healthy' as const, hq: false, paid: false, paidApproved: false }));
    let runs = 0;
    let unavailable = true;
    const cells = new Set<string>();
    const deps: DailyDeps = {
      dir: join(ctx.universeRoot, 'desktop-daily'), now: new Date('2026-12-20T09:00:00Z'), cut: 'abcdef1234', version: '9.9.9',
      run: async (cut, dir) => {
        runs++;
        return desktopAtCut(cut, dir, facts, async (_host, request) => ({
          ok: !(request.os === suite.os[0] && request.flow === 'chat-turn'), frame: 'synthetic desktop frame',
          ...(request.step.do === 'menu' ? { menuEntries: recordedMenu(request.os) } : {}),
        }));
      },
      handoff: async (_board, cell) => {
        cellDoor(draftContractAtDoor(cell).input);
        if (unavailable) { unavailable = false; throw Error('synthetic board outage'); }
        cells.add(cell.id);
      },
    };
    let interrupted = false;
    try { await runDesktopDailyRegression(deps); } catch (error) {
      if ((error as Error).message !== 'synthetic board outage') throw error;
      interrupted = true;
    }
    const retry = await runDesktopDailyRegression(deps);
    const repeat = await runDesktopDailyRegression({ ...deps, cut: 'bbbbbbb' });
    const sameDayRuns = runs;
    const tomorrow = await runDesktopDailyRegression({ ...deps, now: new Date('2026-12-21T09:00:00Z') });
    const actual = { interrupted, retry: retry.reused, repeat: repeat.reused, sameDayRuns, runs,
      nextDayReused: tomorrow.reused, verdict: retry.verdict, cells: [...cells].sort() };
    const expected = { interrupted: true, retry: true, repeat: true, sameDayRuns: 1, runs: 2,
      nextDayReused: false, verdict: 'fail', cells: [
        'DESKTOP-REGRESSION-2026-12-20-WIN32-1-CHAT-TURN',
        'DESKTOP-REGRESSION-2026-12-21-WIN32-1-CHAT-TURN',
      ] };
    ctx.recorder.event('desktop.daily-regression', actual);
    return isDeepStrictEqual(actual, expected) ? { ok: true } : { ok: false, diff: JSON.stringify({ expected, actual }) };
  },
}];
