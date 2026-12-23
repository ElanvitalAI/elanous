// `eln rtcu` — Realtime computer use (screen hand, stop, and supervisor KPIs).
import type { Command } from 'commander';
import { cellLines } from '../rtcu/cells-plan.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import {
  computeRtcuSupervisorStats, formatRtcuSupervisorStats, type RtcuSupervisorStats, type RtcuSupervisorStatsOptions,
} from '../rtcu/supervisor-stats.js';

type Hand = Awaited<ReturnType<typeof import('../graph-runner/capability-providers/computer-use-host-native.js').desktopHand>>;
const here = { platform: process.platform as string, root: effectiveInstanceRoot,
  hand: async (): Promise<Pick<Hand, 'runHandPlan'>> => (await import('../graph-runner/capability-providers/computer-use-host-native.js')).desktopHand() };

export interface RtcuCliDeps {
  readonly write?: (line: string) => void;
  readonly nowMs?: number;
  readonly computeStats?: (opts: RtcuSupervisorStatsOptions) => RtcuSupervisorStats;
  readonly platform?: string;
  readonly root?: () => string;
  readonly hand?: () => Promise<Pick<Hand, 'runHandPlan'>>;
}

export function registerRtcuCommands(program: Command, deps: RtcuCliDeps = {}): Command {
  const env = {
    platform: deps.platform ?? here.platform,
    root: deps.root ?? here.root,
    hand: deps.hand ?? here.hand,
  };
  const rtcu = program.command('rtcu').description('Realtime computer use (screen hand and supervisor KPIs)');
  rtcu.command('hand').argument('[action]', 'Use print to approve one recognized print dialog').description('Use one allowed app window under the supervisor. Closed unless this computer opted in as a test machine')
    .requiredOption('--app <process>', 'Target process name, for example Notepad')
    .option('--type <text>', 'Text to type at the caret')
    .option('--cells <rows>', 'Worksheet cells to fill from the selected cell, as JSON rows of text')
    .option('--save', 'Press Ctrl+S after typing')
    .option('--execute', 'Required to send real input. Without it the command only rehearses: it prints the plan and sends nothing')
    .action(async (action: string | undefined, opts: { app: string; type?: string; cells?: string; save?: boolean; execute?: boolean }) => {
      const saveChord = env.platform === 'darwin' ? 'cmd+s' : 'ctrl+s';
      const lines = [...(opts.type ? [`type "${opts.type}"`] : []), ...(opts.cells ? cellLines(JSON.parse(opts.cells)) : []), ...(opts.save ? [`hotkey ${saveChord}`] : [])];
      const print = (value: unknown) => console.log(JSON.stringify(value));
      const refuse = (reason: string) => { print({ ok: false, reason }); process.exitCode = 1; };
      if (action && action !== 'print') return refuse('Unknown hand action.');
      if (action === 'print' && lines.length) return refuse('Print must be a separate action.');
      if (!lines.length && action !== 'print') return refuse('Nothing to do: pass --type or --save.');
      if (!opts.execute) return print({ mode: 'dry-run', sent: 0, next: 'Nothing was sent. Add --execute to approve the action.', app: opts.app, steps: action === 'print' ? ['print'] : lines.map(line => line.split(' ')[0]) });
      if (env.platform !== 'win32' && env.platform !== 'darwin') return refuse('Real input is available on Windows and macOS only.');
      const { DesktopAppNeeded } = await import('../platform/desktop-only.js');
      const hand = await env.hand().catch((error: unknown) => {
        if (error instanceof DesktopAppNeeded) return error.message;
        throw error;
      });
      if (typeof hand === 'string') return refuse(hand);
      const result = await hand.runHandPlan(env.root(), opts.app, lines, action === 'print' ? { printAction: true } : undefined);
      print(result);
      if (!result.ok) process.exitCode = 1;
    });
  rtcu.command('stop').description('Stop the hand run that is controlling this screen')
    .action(async () => {
      const { requestHandStop } = await import('../rtcu/hand-stop.js');
      requestHandStop(env.root(), 'cli');
      console.log(JSON.stringify({ ok: true, requested: 'stop' }));
    });
  rtcu.command('supervisor').description('Computer-use supervisor telemetry and intervention KPIs')
    .command('stats')
    .description('Show supervisor intervention and false-positive KPIs')
    .option('--state-root <directory>', 'Instance root containing computer-use/supervisor.jsonl')
    .option('--since <window>', 'Time window (e.g. 30m, 24h, 7d, ISO timestamp)')
    .option('--json', 'Emit supervisor KPIs as JSON')
    .action((opts: { stateRoot?: string; since?: string; json?: boolean }, command: Command) => {
      try {
        const stats = (deps.computeStats ?? computeRtcuSupervisorStats)({
          stateRoot: opts.stateRoot ?? env.root(), since: opts.since, nowMs: deps.nowMs,
        });
        (deps.write ?? console.log)(opts.json ? JSON.stringify(stats) : formatRtcuSupervisorStats(stats));
      } catch (error) {
        command.error(`Cannot read RTCU supervisor stats: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  return rtcu;
}
