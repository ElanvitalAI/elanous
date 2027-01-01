// VERB-RESEARCH-STUCK-RUN (0.4.23 P0) — verb-research@1 recovers its own stuck runs.
// S: a verb-research run whose runner died (host restart, kill) stays `running` in the ledger forever: nothing observes it, nothing resumes it.
// C: `graph runs stop` / `resume` exist per run, but no caller sweeps a verb's ledger, so «0 stuck runs» was never an observed fact.
// Q: who finds the stuck runs of the verb, stops them, resumes them, and records the final state of each — or says honestly that one remains?
// A: this file — a stuck run = status `running` whose owner process is gone (or cannot be verified). Repair = the existing `manageGraphRun`
//    stop (writes the failed + stoppedAt ledger) followed by the existing `runGraph` resume. Every outcome (final state per run · each
//    failure by phase · stuck runs still left) is returned AND appended to `<root>/graph-runs/<graph>/stuck-recovery.jsonl`.
// 세 얼굴: 관측 = the report + the jsonl record / 판단 근거 = owner liveness (graphRunAlive) / 수복과 인계 = stop → resume; a step that
//          fails is recorded with its phase and the run stays listed in `stuckRemaining` (never a silent «clean»).
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { GraphRunOptions, GraphRunState } from './runner-types.js';
import { graphRunAlive } from './runner/state-store.js';
import { lookupGraphRuns, manageGraphRun, runGraph } from './runner.js';

export const VERB_RESEARCH_GRAPH_ID = 'verb-research';

export type StuckRunPhase = 'stop' | 'resume' | 'record';
export interface StuckRunFailure { readonly runId: string; readonly phase: StuckRunPhase; readonly error: string }

export interface StuckRunReport {
  readonly graphId: string;
  readonly repair: boolean;
  /** Run ids that were `running` without a live owner when the sweep began. */
  readonly found: readonly string[];
  readonly stopped: readonly string[];
  readonly resumed: readonly string[];
  /** Ledger status of every found run after the sweep (`missing` when the ledger can no longer be read). */
  readonly finalStates: Readonly<Record<string, string>>;
  readonly failures: readonly StuckRunFailure[];
  /** Runs still `running` without a live owner after the sweep. */
  readonly stuckRemaining: readonly string[];
  readonly stuckRemains: boolean;
}

export interface StuckRunDeps {
  readonly graphId?: string;
  readonly root?: string;
  /** Repair on = stop + resume each stuck run; off = observe only. */
  readonly repair: boolean;
  readonly processStartMs?: (pid: number) => number | null;
  readonly now?: () => Date;
  /** Seams for the stop and resume steps (default: the real runner). */
  readonly stop?: (run: GraphRunState, root: string) => GraphRunState;
  readonly resume?: (run: GraphRunState, root: string) => Promise<GraphRunState>;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Default resume: the real runner continues the stopped (failed) run from its last unfinished node, as `graph runs resume` does. */
export async function resumeStoppedRun(run: GraphRunState, root: string, extraDeps: GraphRunOptions['deps'] = {}): Promise<GraphRunState> {
  if (!run.graphPath) throw new Error(`run has no recorded graph path: ${run.graphId}/${run.runId}`);
  const from = [...run.nodes].reverse().find((node) => !node.ok)?.nodeId;
  if (!from) throw new Error(`stopped run has no unfinished node to resume from: ${run.graphId}/${run.runId}`);
  return runGraph(run.graphPath, { resumeRunId: run.runId, resumeGraphId: run.graphId, fromNodeId: from, quiet: true, routeGraphEvents: false, deps: { ...extraDeps, root } });
}

export function recoverRecordPath(root: string, graphId: string): string {
  return join(root, 'graph-runs', graphId, 'stuck-recovery.jsonl');
}

/** Find the stuck runs of one graph, repair them when asked, record the final states and say whether any stuck run remains. */
export async function recoverStuckVerbRuns(deps: StuckRunDeps): Promise<StuckRunReport> {
  const graphId = deps.graphId ?? VERB_RESEARCH_GRAPH_ID;
  const root = deps.root ?? effectiveInstanceRoot();
  const stop = deps.stop ?? ((run, base) => manageGraphRun(run.graphId, run.runId, 'stop', base, deps.processStartMs));
  const resume = deps.resume ?? ((run, base) => resumeStoppedRun(run, base));
  const failures: StuckRunFailure[] = [];

  const read = (): GraphRunState[] => lookupGraphRuns(root, { graphId }).runs;
  // `unknown` owner (no pid in the ledger) cannot be proven alive, so it counts as stuck and stop refuses it loudly.
  const stuck = (): GraphRunState[] => read().filter((run) => run.status === 'running' && graphRunAlive(run, deps.processStartMs) !== true)
    .sort((a, b) => a.runId.localeCompare(b.runId));

  const initial = stuck();
  const found = initial.map((run) => run.runId);
  const stopped: string[] = [];
  const resumed: string[] = [];

  if (deps.repair) {
    for (const run of initial) {
      let stoppedRun: GraphRunState;
      try { stoppedRun = stop(run, root); stopped.push(run.runId); }
      catch (error) { failures.push({ runId: run.runId, phase: 'stop', error: message(error) }); continue; }
      try {
        const result = await resume(stoppedRun, root);
        if (result.status === 'failed') throw new Error(`resume returned failed for ${run.runId}`);
        resumed.push(run.runId);
      }
      catch (error) { failures.push({ runId: run.runId, phase: 'resume', error: message(error) }); }
    }
  }

  const after = read();
  const finalStates: Record<string, string> = {};
  for (const runId of found) finalStates[runId] = after.find((run) => run.runId === runId)?.status ?? 'missing';
  const stuckRemaining = stuck().map((run) => run.runId);

  const base = { graphId, repair: deps.repair, found, stopped, resumed, finalStates, stuckRemaining, stuckRemains: stuckRemaining.length > 0 };
  try {
    const file = recoverRecordPath(root, graphId);
    mkdirSync(join(root, 'graph-runs', graphId), { recursive: true });
    appendFileSync(file, `${JSON.stringify({ at: (deps.now?.() ?? new Date()).toISOString(), ...base, failures })}\n`);
  } catch (error) {
    failures.push({ runId: '-', phase: 'record', error: message(error) });
  }
  return { ...base, failures };
}
