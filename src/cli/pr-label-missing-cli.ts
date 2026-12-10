// PR-LABEL-MISSING-NONBLOCKING-1 — registered draft-PR handler on the real CLI.
// Labels are not an input. A missing label still opens the draft; no opener keeps the branch.
import { readFileSync } from 'node:fs';
import type { Command } from 'commander';
import {
  executeOrchestratorPreserveStage,
} from '../self-implement/orchestrator.js';
import type { PreserveStageAsk } from '../self-implement/stages/preserve.js';
import type { StageContext } from '../self-implement/stages/context.js';
import type { StagePrior } from '../self-implement/stages/envelope.js';

export interface PrLabelMissingCliDeps {
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
  readonly stateRoot?: string;
  readonly openDraftPr?: PreserveStageAsk['openDraftPr'];
}

interface EventFile {
  readonly runId?: string;
  readonly stage?: PreserveStageAsk['stage'];
  readonly reason?: string;
  readonly worktreePath?: string;
  readonly branch?: string;
  readonly title?: string;
  readonly disposition?: PreserveStageAsk['disposition'];
  readonly open?: boolean;
}

function emit(deps: PrLabelMissingCliDeps, code: number, body: unknown): number {
  (deps.out ?? ((line: string) => process.stdout.write(`${line}\n`)))(JSON.stringify(body));
  return code;
}

function fail(deps: PrLabelMissingCliDeps, reason: string): number {
  (deps.err ?? ((line: string) => process.stderr.write(`${line}\n`)))(`self preserve: ${reason}`);
  return 2;
}

/** Drive the exported draft-PR handler. The event carries no label field. */
export async function prLabelMissingDraft(
  file: string | undefined,
  deps: PrLabelMissingCliDeps = {},
): Promise<number> {
  if (!file || !deps.stateRoot) return fail(deps, 'event file and --config-dir are required');
  let event: EventFile;
  try {
    event = JSON.parse(readFileSync(file, 'utf8')) as EventFile;
  } catch (error) {
    return fail(deps, error instanceof Error ? error.message : String(error));
  }
  if (!event.runId || !event.stage || !event.worktreePath || !event.branch || !event.title) {
    return fail(deps, 'event is missing the draft-PR fields');
  }
  const ask: PreserveStageAsk = {
    runId: event.runId,
    stage: event.stage,
    reason: event.reason ?? 'label set was not observed',
    worktreePath: event.worktreePath,
    branch: event.branch,
    title: event.title,
    disposition: event.disposition ?? 'draft-pr',
    preserveBranch: () => true,
    ...(event.open === false || !deps.openDraftPr ? {} : { openDraftPr: deps.openDraftPr }),
  };
  const output = await executeOrchestratorPreserveStage(
    ask,
    {} as StageContext,
    {} as StagePrior,
  );
  return emit(deps, output.exit === 'done' ? 0 : 1, {
    ok: output.exit === 'done',
    exit: output.exit,
    mode: output.result.mode,
    number: output.result.prNumber,
    preserved: output.result.preserved,
  });
}

export function registerPrLabelMissingCommand(self: Command, deps: PrLabelMissingCliDeps = {}): void {
  self.command('preserve')
    .description('open a draft PR from a synthetic event; labels are not required')
    .argument('<event>', 'synthetic draft-PR event JSON')
    .action((file: string) => {
      void prLabelMissingDraft(file, deps).then((code) => { process.exitCode = code; });
    });
}
