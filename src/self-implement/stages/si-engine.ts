/**
 * TA-GRAPH-1124 PR-3 → HARNESS-TO-GRAPH-COMPLETE 2c — the self-implement pipeline driver: `runGraph(si-pipeline)` only.
 *
 * Bridges the 8 in-place step closures of `runSelfImplementInner` (`implement`, `gate`, `review`, `rework`,
 * `main-sync`, `regate`, `open-pr`, `merge`) to `runGraph('graphs/units/si-pipeline/si-pipeline.yaml')` with in-process
 * handlers (`handler:si-*`), persisting a real `si-pipeline` run ledger (`graphRunId`). The old two-phase switch driver
 * (and its land loop) is deleted (2c): its walks are kept as recorded baselines (__fixtures__/si-parity-legacy-baseline.json ·
 * harness-parity-legacy-baseline.json) that the graph must keep matching.
 */

import { closeSync, existsSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { graphContractValueMatches } from '../../graph-runner/capabilities.js';
import { classifyFailureHandler } from '../../graph-runner/classify-failure-handler.js';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandlerRegistry, InProcessHandlerResult } from '../../graph-runner/in-process-registry.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { implementAbortClass } from '../implement-budget.js';
import type { SelfImplementResult } from '../orchestrator.js';
import { debug } from '../../debug/log.js';
import { RUN_REPORT_ID_ENV, RUN_REPORT_ROOT_ENV, writeRunReport, type RunReportPhase } from '../../worker/run-report-outbox.js';

function reportRun(phase: RunReportPhase, status?: 'done' | 'failed'): void {
  const endingId = process.env[RUN_REPORT_ID_ENV]?.trim(), root = process.env[RUN_REPORT_ROOT_ENV]?.trim();
  if (!endingId || !root) return;
  try { writeRunReport(root, { endingId, source: 'run', phase, ...(status ? { status } : {}) }); }
  catch (error) { debug.log('self-implement', 'ending-report-write-failed', { phase, error: String(error) }); }
}

/** One engine left. `'legacy'` is still READ (older hosts pin it into Pod children · old configs) and means the graph. */
export type SelfImplementEngine = 'graph';

/** H7 (SI-POD-ENGINE-ENV-PIN): single env variable carrying the engine choice into Pod children. */
export const SELF_IMPLEMENT_ENGINE_ENV = 'ELANOUS_SELF_IMPLEMENT_ENGINE';

export function parseSelfImplementEngine(value: unknown): SelfImplementEngine | undefined {
  if (value === 'graph' || value === 'legacy') return 'graph';
  return undefined;
}

export const SI_PIPELINE_GRAPH_PATH = resolve(import.meta.dir, '../../../graphs/units/si-pipeline/si-pipeline.yaml');

export interface SiLandPhase {
  readonly mainSyncStep: () => Promise<string>;
  readonly regateStep: () => Promise<string>;
  readonly openPrStep: () => Promise<string>;
  readonly mergeStep: () => Promise<string>;
  readonly getLandResult: () => Omit<SelfImplementResult, 'runId'> | undefined;
}

export interface SiPipelineDriverInput {
  readonly runId: string;
  /** Optional state root for `runGraph` ledger persistence; defaults to `effectiveInstanceRoot()`. */
  readonly graphStateRoot?: string;
  /** Optional path override for `si-pipeline.yaml`; defaults to shipped `graphs/units/si-pipeline/si-pipeline.yaml`. */
  readonly graphPath?: string;
  /** True when the run has main-sync seams (`mergeMain && commitWork`). */
  readonly hasMainSync: () => boolean;
  readonly reworkStep: () => Promise<string>;
  readonly implementStep: () => Promise<string>;
  readonly gateStep: () => Promise<string>;
  readonly reviewStep: () => Promise<string>;
  /** Prepares landing state once after iteration finishes and returns the 4 landing step closures. */
  readonly enterLandPhase: () => SiLandPhase;
  readonly getIterationResult: () => Omit<SelfImplementResult, 'runId'> | undefined;
  /** Called before `runGraph` begins so outer timeout/catch paths still record `graphRunId`. */
  readonly onGraphRunId?: (graphRunId: string) => void;
}

function safeGraphRunId(runId: string): string {
  const cleaned = runId.replace(/[^A-Za-z0-9._-]/g, '_');
  return `si-${cleaned || 'run'}`;
}

/** A harness run id can walk the pipeline more than once (relaunch · resume-as-new · a test reusing its id): each walk gets
 *  its own ledger (`si-<run>`, then `si-<run>-2` …) — the runner refuses an existing run id (HARNESS-TO-GRAPH-COMPLETE 3b).
 *  HARNESS-ORCHESTRATE-GRAPH-RUNID-RACE (12-04 01:30 aws1 · `harness orchestrate --concurrency 8`): eight PROCESSES shared one
 *  parent run id — «exists?» then «create» let two of them pick the same id («run id already exists» → SELF_IMPL_FAILED). The
 *  id is now RESERVED atomically: an O_EXCL claim file per candidate (`graph-runs/si-pipeline/.walk-claims/<id>.claim` · holds
 *  the pid) — exactly one process wins each id, the others move on to the next number. A claim is never reused. */
export function freeGraphRunId(base: string, stateRoot: string): string {
  const dir = join(stateRoot, 'graph-runs', 'si-pipeline');
  const claims = join(dir, '.walk-claims');
  mkdirSync(claims, { recursive: true });
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (existsSync(join(dir, `${id}.json`))) continue;
    let fd: number;
    try { fd = openSync(join(claims, `${id}.claim`), 'wx'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    try { writeSync(fd, `${process.pid}\n`); } finally { closeSync(fd); }
    return id;
  }
}

const AUTOPSY_ARTIFACT_SCHEMA = {
  type: 'object',
  required: ['outcome', 'result', 'evidence'],
  properties: {
    outcome: { enum: ['recover', 're-author', 'split', 'land-repair', 'needs-human', 'no-action'] },
    result: { type: 'object', required: ['route'], properties: { route: { type: 'string' } } },
    evidence: { type: 'object', required: ['handler'], properties: { handler: { enum: ['classify-failure'] } } },
  },
};

function isAutopsyArtifact(value: unknown): value is { outcome: string; result: { route: string } } {
  return graphContractValueMatches(AUTOPSY_ARTIFACT_SCHEMA, value);
}

async function runGraphDriver(input: SiPipelineDriverInput): Promise<Omit<SelfImplementResult, 'runId'>> {
  const stateRoot = input.graphStateRoot ?? effectiveInstanceRoot();
  const graphRunId = freeGraphRunId(safeGraphRunId(input.runId), stateRoot);
  input.onGraphRunId?.(graphRunId);

  let round0Prepared = false;
  let landPhase: SiLandPhase | undefined;
  let mainSyncRan = false;
  let hasCaughtError = false;
  let caughtError: unknown;
  let handoff: string | undefined;

  const ensureLand = (): SiLandPhase => {
    if (!landPhase) landPhase = input.enterLandPhase();
    return landPhase;
  };

  // HARNESS-ORCHESTRATE-GRAPH-RUNID-RACE: a step that ends on a failure stage carries its cause into the node result — the
  // runner otherwise records «Node implement failed without a diagnostic» and the supervisor reads no-progress.
  const diagnostic = (outcome: string): string => {
    const r = landPhase?.getLandResult() ?? input.getIterationResult();
    const detail = typeof r?.detail === 'string' && r.detail.trim() ? r.detail.trim() : null;
    return detail ? `${outcome}: ${detail}` : `step ended at stage ${outcome}`;
  };
  const guardStep = async (fn: () => Promise<InProcessHandlerResult>, implementing = false): Promise<InProcessHandlerResult> => {
    try {
      const r = await fn();
      reportRun('progress');
      return r.ok || r.error || r.outcome.startsWith('__') ? r : { ...r, error: diagnostic(r.outcome) };
    } catch (error) {
      reportRun('progress');
      hasCaughtError = true;
      caughtError = error;
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, outcome: '__threw__', error: implementing ? `implement-abort=${implementAbortClass(message)} · ${message}` : message };
    }
  };

  const inProcessHandlers: InProcessHandlerRegistry = {
    'si-implement': () => guardStep(async () => {
      if (!round0Prepared) {
        round0Prepared = true;
        const prep = await input.reworkStep();
        if (prep !== 'implement') {
          if (prep === 'land') {
            ensureLand();
            return { ok: true, outcome: input.hasMainSync() ? 'main-sync' : 'open-pr' };
          }
          return { ok: false, outcome: prep };
        }
      }
      const outcome = await input.implementStep();
      if (outcome === 'gate') return { ok: true, outcome: 'continue' };
      if (outcome === 'aborted') {
        const detail = diagnostic(outcome);
        return { ok: false, outcome, error: `implement-abort=${input.getIterationResult()?.implementAbortReason ?? implementAbortClass(detail)} · ${detail}` };
      }
      return { ok: false, outcome };
    }, true),

    'si-gate': () => guardStep(async () => {
      const outcome = await input.gateStep();
      if (outcome === 'review' || outcome === 'rework') return { ok: true, outcome };
      if (outcome === 'land') {
        ensureLand();
        return { ok: true, outcome: input.hasMainSync() ? 'main-sync' : 'open-pr' };
      }
      return { ok: false, outcome };
    }),

    'si-review': () => guardStep(async () => {
      const outcome = await input.reviewStep();
      if (outcome === 'rework') return { ok: true, outcome: 'rework' };
      if (outcome === 'land') {
        ensureLand();
        return { ok: true, outcome: input.hasMainSync() ? 'main-sync' : 'open-pr' };
      }
      return { ok: false, outcome };
    }),

    'si-rework': () => guardStep(async () => {
      const outcome = await input.reworkStep();
      if (outcome === 'implement') return { ok: true, outcome: 'continue' };
      if (outcome === 'land') {
        ensureLand();
        return { ok: true, outcome: input.hasMainSync() ? 'main-sync' : 'open-pr' };
      }
      return { ok: false, outcome };
    }),

    'si-main-sync': () => guardStep(async () => {
      const land = ensureLand();
      mainSyncRan = true;
      const outcome = await land.mainSyncStep();
      // FLEET-BATCH-PR-REPAIR-NO-COMMIT (12-15 run-4625c7ec: review → main-sync → «worktree-completed» → no outgoing edge → the walk
      // failed): a worktree-only completion is the run's done terminal here too, as in si-open-pr.
      if (outcome === 'regate' || outcome === 'open-pr' || outcome === 'worktree-completed') return { ok: true, outcome };
      return { ok: false, outcome };
    }),

    'si-regate': () => guardStep(async () => {
      const land = ensureLand();
      const outcome = await land.regateStep();
      if (outcome === 'open-pr') return { ok: true, outcome: 'continue' };
      return { ok: false, outcome };
    }),

    'si-gate-stop': () => guardStep(async () => {
      const failure = landPhase?.getLandResult() ?? input.getIterationResult();
      return {
        ok: true,
        outcome: 'continue',
        result: {
          ask: 'Classify the terminal self-implement gate failure.',
          run: failure?.detail?.trim()
            ? { status: 'failed', stage: 'gate-failed', error: { message: failure.detail } }
            : null,
        },
      };
    }),
    'classify-failure': classifyFailureHandler,
    'si-verify-autopsy': ({ outputs }) => {
      const artifact = outputs.autopsy;
      const valid = isAutopsyArtifact(artifact) && artifact.result.route === artifact.outcome;
      const reason = !valid ? 'Autopsy artifact is missing or violates its contract.'
        : artifact.outcome === 'needs-human' || artifact.outcome === 'no-action'
          ? 'Autopsy did not identify a recovery action.'
          : undefined;
      return {
        ok: valid,
        outcome: reason ? 'needs-human' : 'stop',
        result: { reason },
        evidence: { artifact: 'autopsy', valid },
        ...(!valid && reason ? { error: reason } : {}),
      };
    },
    'si-ask-for-help': ({ outputs }) => {
      const verification = outputs.verify as { result?: { reason?: string } } | undefined;
      handoff = verification?.result?.reason ?? 'The pipeline could not determine a safe recovery action.';
      return {
        ok: true,
        outcome: 'continue',
        result: { ask: 'Review the gate failure and provide a recovery action.', reason: handoff },
      };
    },

    'si-open-pr': () => guardStep(async () => {
      const land = ensureLand();
      if (!mainSyncRan) {
        mainSyncRan = true;
        const pre = await land.mainSyncStep();
        if (pre !== 'open-pr') {
          return { ok: pre === 'worktree-completed', outcome: pre };
        }
      }
      const outcome = await land.openPrStep();
      if (outcome === 'merge') return { ok: true, outcome: 'continue' };
      return { ok: outcome === 'pr-opened' || outcome === 'worktree-completed', outcome };
    }),

    'si-merge': () => guardStep(async () => {
      const land = ensureLand();
      const outcome = await land.mergeStep();
      return { ok: outcome === 'merged' || outcome === 'pr-opened' || outcome === 'merge-ready', outcome };
    }),
  };

  const graphState = await runGraph(input.graphPath ?? SI_PIPELINE_GRAPH_PATH, {
    runId: graphRunId,
    quiet: true,
    routeGraphEvents: false,
    deps: {
      root: stateRoot,
      inProcessHandlers,
      edgeCapabilities: new Set(input.hasMainSync() ? ['mergeMain', 'commitWork'] : []),
    },
  });

  if (hasCaughtError) throw caughtError;

  const finalResult = landPhase?.getLandResult() ?? input.getIterationResult();
  if (finalResult === undefined) {
    throw new Error(
      `self-implement graph driver ended without a result (status=${graphState.status}, path=${graphState.path.join('->')})`,
    );
  }
  return {
    ...finalResult,
    ...(handoff ? { detail: [finalResult.detail, `Human input required. ${handoff}`].filter(Boolean).join(' ') } : {}),
    engine: 'graph',
    graphRunId: graphState.runId,
  };
}

/** Drive the self-implement pipeline through `runGraph(si-pipeline)` (the only engine since 2c). */
export async function driveSiPipeline(input: SiPipelineDriverInput): Promise<Omit<SelfImplementResult, 'runId'>> {
  reportRun('start');
  try {
    const result = await runGraphDriver(input);
    reportRun('end', result.ok ? 'done' : 'failed');
    return result;
  } catch (error) {
    reportRun('end', 'failed');
    throw error;
  }
}
