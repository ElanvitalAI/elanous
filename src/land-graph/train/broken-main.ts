import { join } from 'node:path';
import { readLedger } from '../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { closeMainBuildFixed, failures, submitFailure } from '../../kit/failure-inbox/index.js';

/**
 * BROKEN-MAIN-GETS-A-GOAL — main itself is broken in a way that is not one red test: its web screen, its desktop program, its iPhone app or the helper of its Mac app does not build.
 * A main that nobody could measure is not broken: that is a host to repair, and HEAL has it.
 * The report makes its repair goal at once, ahead of every other goal (fleet-conductor.yaml board.main_broken_ids).
 * On 12-23 23:54 the web build broke and was reported 43 times in 45 minutes. Its record waited for the sweep of the inbox behind 1,877
 * others, so nobody was sent and a person found it by chance.
 */
export type BrokenMain = 'web-build' | 'desktop-build' | 'start-build' | 'ios-build' | 'mac-helper-build';
export interface BrokenMainReport {
  what: BrokenMain;
  /** One sentence that stays the same from report to report. Times and counts belong in `evidence`. */ line: string;
  head: string; evidence: string;
  /** What to repair and what proves it. */ done: string;
}
const refOf = (what: BrokenMain) => 'main-' + what;

/** Every report of the same break is one record and one goal. A goal that ended without a repair is sent again by the next report,
 *  not by the sweep of the inbox: that one had stopped on the night this was written for. */
export async function reportBrokenMain(root: string, r: BrokenMainReport, now: number) {
  const open = failures(root).find(x => x.closed === undefined && x.ref === refOf(r.what));
  const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root), goal = open?.goalId ? readLedger({ dir }).goals[open.goalId] : undefined;
  const again = !!goal && !goal.pr && ['failed', 'carded'].includes(goal.status);
  return submitFailure(r.line, { kind: 'loop', ref: refOf(r.what), by: 'TRAIN-MANAGER', head: r.head, evidence: r.evidence, done: r.done,
    priority: 'P0', goalId: `MAIN-BROKEN-${r.what.toUpperCase()}-${r.head.slice(0, 12).toUpperCase()}` }, root, now, again);
}

/** Main is measured well again: the record closes, and a goal that has not started is taken back. */
export async function brokenMainFixed(root: string, what: BrokenMain, receipt: string, now: number): Promise<void> {
  for (const row of failures(root)) if (row.closed === undefined && row.ref === refOf(what)) await closeMainBuildFixed(row.id, receipt, root, now);
}
