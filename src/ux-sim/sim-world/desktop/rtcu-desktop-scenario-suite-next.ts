// RTCU-DESKTOP-SCENARIO-SUITE-NEXT — Daily desktop scenario suite runs once per UTC day and populates failure cells.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { desktopAtCut, loadSuite } from '../../../land-graph/desktop-scenario-suite.js';
import { runDesktopDailyRegression, type DailyDeps } from '../../../land-graph/desktop-daily-regression.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { cellDoor, draftContractAtDoor } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { recordedMenu } from './desktop-menu-recording.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-DESKTOP-SCENARIO-SUITE-NEXT',
    title: 'Daily desktop scenario suite runs once per UTC day and populates failure cells',
    async run(ctx) {
      const diffs: string[] = [];
      const expectEq = (what: string, got: unknown, want: unknown) => {
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          diffs.push(`${what}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
        }
      };

      const decl = readTriggerDecl('graphs/desktop-daily-regression/graph.yaml', REPO_ROOT);
      expectEq('daily trigger', [decl.graphId, decl.cron], ['desktop-daily-regression', '0 9 * * *']);

      const suite = loadSuite();
      const facts = suite.os.map((os, i) => ({
        host: `sim-${ctx.seed}-${i}`,
        tags: [suite.hosts[os]!],
        health: 'healthy' as const,
        hq: false,
        paid: false,
        paidApproved: false,
      }));

      const dir = join(ctx.universeRoot, 'desktop-daily');
      let runs = 0;
      let boardOutage = true;
      const cells = new Set<string>();
      const deps: DailyDeps = {
        dir,
        now: new Date('2026-12-20T09:00:00Z'),
        cut: 'abcdef1234',
        version: '0.4.24',
        run: async (cut, runDir) => {
          runs++;
          return desktopAtCut(cut, runDir, facts, async (_host, request) => {
            const fail =
              (request.os === 'win32' && request.flow === 'chat-turn') ||
              (request.os === 'darwin' && request.flow === 'auto-update');
            return { ok: !fail, frame: fail ? 'unexpected-frame' : `ok:${request.os}:${request.flow}`,
              ...(request.step.do === 'menu' ? { menuEntries: recordedMenu(request.os) } : {}) };
          });
        },
        handoff: async (_board, cell) => {
          cellDoor(draftContractAtDoor(cell).input);
          if (boardOutage) {
            boardOutage = false;
            throw Error('synthetic board outage');
          }
          cells.add(cell.id);
        },
      };

      let interrupted = false;
      try {
        await runDesktopDailyRegression(deps);
      } catch (error) {
        if ((error as Error).message !== 'synthetic board outage') throw error;
        interrupted = true;
      }
      expectEq('outage interrupted before handoff', interrupted, true);

      const retry = await runDesktopDailyRegression({ ...deps, now: new Date('2026-12-20T12:00:00Z') });
      const repeat = await runDesktopDailyRegression({ ...deps, now: new Date('2026-12-20T23:00:00Z'), cut: 'bbbbbbb' });
      expectEq('same-day retry reuses receipt', [retry.reused, repeat.reused, runs], [true, true, 1]);

      const day1Receipt = JSON.parse(readFileSync(join(dir, '2026-12-20', 'daily.json'), 'utf8')) as {
        day: string;
        table: { verdict: string; counts: Record<string, number>; rows: unknown[] };
        handedOff: string[];
      };
      expectEq('day 1 receipt day', day1Receipt.day, '2026-12-20');
      expectEq('day 1 table rows', day1Receipt.table.rows.length, 20);
      expectEq('day 1 table counts', day1Receipt.table.counts, { pass: 18, fail: 2, missing: 0, 'needs-human': 0 });
      expectEq('day 1 verdict', day1Receipt.table.verdict, 'fail');
      expectEq('day 1 handed off cells', [...day1Receipt.handedOff].sort(), [
        'DESKTOP-REGRESSION-2026-12-20-DARWIN-1-AUTO-UPDATE',
        'DESKTOP-REGRESSION-2026-12-20-WIN32-1-CHAT-TURN',
      ]);

      const tomorrow = await runDesktopDailyRegression({ ...deps, now: new Date('2026-12-21T09:00:00Z') });
      expectEq('next UTC day runs anew', [tomorrow.reused, runs], [false, 2]);

      const latest = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8')) as { day: string };
      expectEq('latest.json updated to day 2', latest.day, '2026-12-21');
      expectEq('all populated failure cells', [...cells].sort(), [
        'DESKTOP-REGRESSION-2026-12-20-DARWIN-1-AUTO-UPDATE',
        'DESKTOP-REGRESSION-2026-12-20-WIN32-1-CHAT-TURN',
        'DESKTOP-REGRESSION-2026-12-21-DARWIN-1-AUTO-UPDATE',
        'DESKTOP-REGRESSION-2026-12-21-WIN32-1-CHAT-TURN',
      ]);

      // Missing hosts: all 20 flows are missing and handed off as failure cells.
      const missingCells: string[] = [];
      const missingRun = await runDesktopDailyRegression({
        dir: join(ctx.universeRoot, 'desktop-daily-missing'),
        now: new Date('2026-12-22T09:00:00Z'),
        cut: 'abcdef1234',
        version: '0.4.24',
        run: async (cut, runDir) => desktopAtCut(cut, runDir, []),
        handoff: async (_board, cell) => {
          cellDoor(draftContractAtDoor(cell).input);
          missingCells.push(cell.id);
        },
      });
      expectEq('missing hosts verdict and cell count', [missingRun.verdict, missingCells.length], ['missing', 20]);

      ctx.recorder.event('desktop.daily-regression', {
        runs,
        day1Counts: day1Receipt.table.counts,
        cells: [...cells].sort(),
        missingCells: missingCells.length,
      });
      ctx.recorder.event('simkit.metric', { tasks: 20, completed: 18, hints: 0 });
      return diffs.length
        ? simWorldFailure(diffs.slice(0, 6).join(' | '), 'daily desktop regression expectations differ')
        : { ok: true };
    },
  },
];
