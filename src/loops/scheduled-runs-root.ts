// SCHEDULED-RUNS-ON-PREVIOUS — when the installed build is fine but its scheduled runs find no gh, aws or gcloud (12-22 14:05), the next ones
// can start from the previous build by its absolute path. Nothing is reinstalled, and the next install ends it by itself: the choice names
// the build it is about. A file of its own, because the previous build rewrites rail-watch.json and drops what it does not know.
//   Observe: <stateRoot>/land-graph/scheduled-runs.json and the rail-watch card · Judge: scheduledRunsChoice · Repair: scheduledRunsRoot; hand over: the card.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import { pinnedGraphPath } from './trigger-launch.js';

export const SCHEDULED_RUNS_SWITCH = 'rail-watch.yaml#scheduled_runs_on_previous';
/** `from` = the package root of the build whose scheduled runs are broken; `sha` and `root` = the last build whose runs were fine. */
export interface ScheduledRunsChoice { readonly from: string; readonly sha: string; readonly root: string; readonly at: string; /** why that build cannot take them */ readonly why?: string }

const file = (stateRoot: string) => join(stateRoot, 'land-graph', 'scheduled-runs.json');
export function readScheduledRunsChoice(stateRoot: string): ScheduledRunsChoice | null {
  try {
    const c = JSON.parse(readFileSync(file(stateRoot), 'utf8')) as ScheduledRunsChoice;
    return typeof c.from === 'string' && typeof c.root === 'string' && typeof c.sha === 'string' ? c : null;
  } catch { return null; }
}
export function writeScheduledRunsChoice(stateRoot: string, choice: ScheduledRunsChoice): void {
  mkdirSync(dirname(file(stateRoot)), { recursive: true });
  const tmp = `${file(stateRoot)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(choice, null, 2));
  renameSync(tmp, file(stateRoot));
}
export const scheduledRunsSwitchedOn = (stateRoot: string): boolean => opsNumber(SCHEDULED_RUNS_SWITCH, stateRoot) === 1;

/** The package root the scheduled runs start from now: the installed one, unless the switch is on and the choice is about that very build. */
export function scheduledRunsRoot(stateRoot: string, installed: string | null): string | null {
  const c = installed ? readScheduledRunsChoice(stateRoot) : null;
  if (!c || c.why || c.from !== installed || !existsSync(join(c.root, 'bin', 'elanous.mjs'))) return installed;
  try { return scheduledRunsSwitchedOn(stateRoot) ? c.root : installed; } catch { return installed; }
}
/** A graph the previous build does not have yet still runs on the installed one. */
export function scheduledGraphPath(installed: string, runs: string, graph: string): string {
  const path = pinnedGraphPath(runs, graph);
  return runs === installed || existsSync(path) ? path : pinnedGraphPath(installed, graph);
}

/** What the card says about the scheduled runs. */
export function scheduledRunsLine(c: ScheduledRunsChoice | null, on: boolean): string {
  if (!c) return 'Scheduled runs stay on this build: no earlier build with working scheduled runs is known.';
  const sha = c.sha.slice(0, 12);
  if (c.why) return `Scheduled runs stay on this build: the previous build ${sha} cannot take them (${c.why}).`;
  return on ? `Scheduled runs start from the previous build ${sha} until a new build is installed.`
    : `Scheduled runs stay on this build. To start them from the previous build ${sha}: eln ops-value set '${SCHEDULED_RUNS_SWITCH}' 1 --by <seat> --why <reason>`;
}
