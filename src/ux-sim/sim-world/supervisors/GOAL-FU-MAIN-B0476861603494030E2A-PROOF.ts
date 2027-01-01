// GOAL-FU-MAIN-B0476861603494030E2A-PROOF: prove #53444 (4e4106e201deaae492ab588eb0c89847f2fd3249) at the real CLI entry points.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CONFIRMED_SIDE_DESCRIPTION =
  'Elanous Side (els) — workspaces, tabs and panes in one screen; the command is `els`. In a terminal, bare `els` opens the whole screen.';
const OLD_TAIL = 'Alias of the els bin';
const RTCU_ENTRY = 'rtcu Realtime computer use (screen hand and supervisor KPIs)';
const WIN_ENTRY = 'win';
const STAGE_ENTRY = 'stage Run or check a presenter talk';

const words = (text: string): string => text.replace(/\s+/g, ' ').trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-B0476861603494030E2A-PROOF',
    title: 'Prove FU-MAIN-B0476861603494030E2A root and side help screens show confirmed description and updated command entries',
    async run(ctx) {
      const state = join(ctx.universeRoot, `help-state-${ctx.seed}`);
      mkdirSync(state, { recursive: true });

      const sideResult = await simCli(['side', '--help'], {
        mode: 'spawn',
        allowPaths: [['side']],
        stateRoot: state,
        cwd: state,
        env: { NODE_ENV: 'development', HERDR_ENV: '', COLUMNS: '300' },
      });
      const sideWords = words(sideResult.stdout);
      const sideHasConfirmed = sideWords.includes(CONFIRMED_SIDE_DESCRIPTION);
      const sideHasOldTail = sideWords.includes(OLD_TAIL);

      const rootResult = await simCli(['--help'], {
        mode: 'spawn',
        allowPaths: [[]],
        stateRoot: state,
        cwd: state,
        env: { NODE_ENV: 'development', COLUMNS: '300' },
      });
      const rootWords = words(rootResult.stdout);
      const rootHasConfirmed = rootWords.includes(CONFIRMED_SIDE_DESCRIPTION);
      const rootHasOldTail = rootWords.includes(OLD_TAIL);
      const rootHasRtcu = rootWords.includes(RTCU_ENTRY);
      const rootHasWin = new RegExp(`\\b${WIN_ENTRY}\\b`).test(rootWords);
      const rootHasStage = rootWords.includes(STAGE_ENTRY);

      const actual = {
        sideExitCode: sideResult.exitCode,
        sideHasConfirmed,
        sideHasOldTail,
        rootExitCode: rootResult.exitCode,
        rootHasConfirmed,
        rootHasOldTail,
        rootHasRtcu,
        rootHasWin,
        rootHasStage,
      };
      const expected = {
        sideExitCode: 0,
        sideHasConfirmed: true,
        sideHasOldTail: false,
        rootExitCode: 0,
        rootHasConfirmed: true,
        rootHasOldTail: false,
        rootHasRtcu: true,
        rootHasWin: true,
        rootHasStage: true,
      };

      ctx.recorder.event('fu-main-b0476861603494030e2a.help-screens', {
        seed: ctx.seed,
        actual,
        expected,
      });

      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return simWorldFailure(
          JSON.stringify({ actual, expected }),
          'Help screen verbatim description or #53444 root command entries mismatch',
        );
      }

      return { ok: true };
    },
  },
];
