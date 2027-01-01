import { policiesDir } from '../kit/ops-values/reader.js';
import { READS_ENV } from './capsule-snapshot-tools.js';
import type { SnapshotLease } from './capsule-isolation.js';
import { unionMemberBrief, unionMember, type UnionMember } from './union-member.js';
import { scratchBodyGib } from '../resource-ledger/body-usage.js';
import { atLeast, logWorkLimits } from './work-limits.js';
import { CHILD_CHECKPOINT_ENV, checkpointPolicy, readChildCheckpoint } from './child-harness-checkpoint.js';
import { createChildWorkspaceLadder, type CloneTree } from './child-workspace-ladder.js';
import { alreadyThere, CODE_INSTRUCTION, CODE_RECEIPT, completeCodeReceipt, fileNothingToChange, fileCodeDeliverable, keepCodeDeliverable, pushCodeDeliverable, validateCodeDeliverable } from './code-deliverable.js';
import { debug } from '../debug/log.js';
import { blockedEvidence, FLEET_STEP, folderMark, judgeBlockedClaim } from './blocked-claim.js';
import { GAVE_UP, openRows, rowContinuation } from './open-rows.js';
import { causeElsewhere, NO_CHANGE, NO_REASON, repairAsk, runtimeLine, saysWhy } from './repair-end.js';
import { askDoctorHere, type AskDoctor } from './ask-doctor.js';
// CAPSULE-LADDER-RAM-PER-RESULT · ladder step ③ — a child harness: ONE process in its OWN worktree as a fleet worker.
// Workspace = a pinned snapshot cloned with CoW into a registered no-checkout worktree when supported,
// otherwise a detached git worktree. The capsule's end is its cleanup (WORKER-UNIFY §18-3): commits after its base sha are saved as
// patches, uncommitted changes as one diff, then the worktree is removed — so a finished capsule leaves 0 worktrees.
// spawn = worktree add + the policy runtime argv ({goal} replaced) with cwd = the worktree · collect = the structured end ·
// stop = SIGTERM to the running turn's process group, no further turn · rss = ps.
// CHILD-HARNESS-CONTINUE (12-02 22:2x capsule measure · 대표 «done-when 까지 이어가기»): one `eln agent --json` run ends on a
// tool-call cap or an interim report, so the capsule runs its turns through `continueChildHarness` — while the reply is
// interim and the cap (policy `continue:` block, sized by the spawn budget) is left, the SAME session continues in the
// SAME worktree. The result is `done`, or an explicit incomplete (blocked · budget) with its reason — never ok with a partial reply.
// ELAN-WORKDIR-CONTRACT (12-03 21:09 · gcp4 test-universe run started the INSTALLED eln through PATH): the capsule is an Elan body.
// Its run contract comes from the parent (params.workdir — resolved once by the task Elan / batch) or, for a bare fleet caller,
// is resolved here once from this process's universe. The body contract (own worktree · scratch · artifacts) is validated before
// anything starts (typed refusal) · `eln` in the runtime argv becomes the contract's eln · the env is the contract's sanitized env
// (never this process's env) · a capsule that FAILED by itself keeps its worktree for autopsy (marker · swept after max age).
// CHILD-HARNESS-RUNS-GRAPH (대표 12-04 01:08): the runtime's ENGINE (policy `engines:`) picks how the capsule runs — `graph` (the
// default runtime) = one process walks the harness graph (si-pipeline via runGraph) from a goal file to a terminal, judged by the
// graph's terminal_status (src/worker/child-harness-graph.ts) · `agent` = the continue loop above. Same worktree · env ·
// process-group stop · salvage · autopsy for both.
// HETERO-M1-WORKGRAPH-RUNTIME (hetero-body@1 · graphs/contracts/hetero-body.yaml): a non-code body (document · data · media) runs the
// contract's work-graph runtime — `eln graph run graphs/work/<completion>.yaml` in its plain work dir (engine graph · judged by that
// graph's terminal_status · done = ≥1 envelope) — and at its end, BEFORE cleanup, writes its elanous/handoff@1 manifest (full on done ·
// partial on a goal-timeout/budget stop · none on a supervisor stop). The old one-turn `document` agent runtime is gone (no dual path).
import { parseRepairRecovery, recoverRepair } from './repair-recovery.js';
import { amend, authorGoal, authorWords, contractOf, guarded, otherCompany, readConditions, sceneOnce, type Authored } from './wrap-author.js';
import { createTriage, endWords, keepsTests, prerequisiteWords, restWords } from './triage.js';
import { walkStep } from '../kit/run-table/walks.js';
import { bodyWrapLive, loadWrapPolicy, markFolder, prepareHandover, restoreFolder, runBodyWrap, type FolderMark } from './body-wrap.js';
import { bodyRatchets, bodyRatchetsAsk, loadBodyCheckPolicy, type BodyCheckPolicy } from './body-ratchets.js';
import { folderCommit, liveCheckRun, productFiles, selfCheck, selfCheckInstruction, type CheckRun } from './self-check.js';
import { installCapsulePush, pushFeedback, checkShipHead, guardSubagentResult, keepPrTests, pushCheckPassed, shippedRatchetsRed, typesElsewhere } from './capsule-pre-push.js';
import { exportedBranches, remoteFrom, securityResultRefusal } from './capsule-security-result.js';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { processTreeRss, processTreeRssBytes } from '../platform/process-tree-probe.js';
import { randomUUID } from 'node:crypto';
import type { TerminateTreeResult } from '../shell-primitive/terminate-tree.js';
import { appendFileSync, existsSync, readFileSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { HARNESS_POLICY_ENV } from '../self-implement/harness-policy.js';
import { appendRunLedgerEntry, loadRunLedger, runLedgerDir } from '../self-implement/run-ledger.js';
import { classifyPodDiedCause, handlePodDiedByCause, recordPodDiedStop } from '../self-implement/pod-died-cause.js';
import { RUN_STOP_EVENT } from '../self-implement/run-stop.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { startChildHarnessProcess, stopChildHarnessProcess } from './child-harness-process.js';
import {
  commitSalvageWork, endAfterSalvage, isGoalTimeoutStop, loadSalvagePushPolicy, needsSalvagePush, ownCommits, salvageCheckout, salvagePush, type SalvagePregateProof, type SalvagePushPolicy,
} from './capsule-salvage-push.js';
import { endAfterShip, isShipMode, loadShipToHqPolicy, shipLocal, type ShipToHqPolicy } from './capsule-ship-to-hq.js';
import { handoverNote, keptFacts, NOTE_SUFFIX } from './handover-note.js';
import { readAskStop } from '../kit/fleet-conductor/ask-terms.js';
import { nameLeftWork } from './left-work.js';
import { folderQuiet, hearHere, liveCapsuleSnapshot, loadSpotCheckpointPolicy, pollInterruption, spotCheckpointPolicyPath, startCapsuleCheckpointer, STOPPED, QUIESCENCE_UNCONFIRMED, type InterruptionNotice, type SpotCheckpointPolicy } from './spot-checkpoint.js';
import { capsuleRulesGate, endAfterRulesGate, liveRulesGateOps, loadRulesGatePolicy, type RulesGateOps, type RulesGatePolicy } from './capsule-rules-gate.js';
import {
  endAfterRepair, fillRepairRuntimeArgv, loadRepairTargetPolicy, repairCommitMessage, repairNote, repairPushBack, repairPushStage, repairTargetOf,
  type RepairPrHead, type RepairTarget, type RepairTargetPolicy,
} from './capsule-repair-target.js';
import {
  CHILD_HARNESS_END_INSTRUCTION,
  CHILD_HARNESS_PR_END_INSTRUCTION,
  childHarnessArgv,
  childHarnessEndLine,
  childResultWithoutPr,
  childHarnessContinueCap,
  continueChildHarness,
  loadChildHarnessContinueSettings,
  parseChildHarnessBudget,
  parseChildHarnessTurn,
  type ChildHarnessContinueResult,
  type ChildHarnessContinueSettings,
} from './child-harness-continue.js';
import {
  attachUnionMemberReceipt,
  childHarnessEngineFor, fillGraphRuntimeArgv, graphNodeKinds, graphTerminalStatus, judgeGraphRunEnd, loadChildHarnessEngineSettings,
  doneArtifactGap, nodeKindDistribution, nodeKindLine, parseGraphRunEnd, prRefInReply, readCapsulePhaseTimings, readGraphRunFailure, readGraphRunPath, requireDoneArtifact,
  findCapsuleRun, latestGraphWalk, withLedgerFacts, readCapsuleStageTimings, findGraphWalkByPid,
  type ChildHarnessEngine, type ChildHarnessEngineSettings,
} from './child-harness-graph.js';
import { fillRuntimeArgv, workerFleetPolicyPath, type FleetDriver, type FleetDriverPolicy } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';
import { renderPrPassport } from './pr-passport.js';
import { fitGoal } from './fit-goal.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { capsulePregateAfterDone, type CapsulePregateOutcome } from './capsule-pregate.js';
import { screenTail } from './fleet-hand.js';
import { readArtifactEnvelopes } from '../kit/elan-organ/artifact.js';
import { loadHeteroBodyContract, parseHandoffReference, type HeteroBodyContract, type HandoffReference } from '../kit/hetero-body/contract.js';
import { fileFleetHandoff, fillWorkGraphArgv, judgeBodyEnd, parseWorkGraphRunEnd, pickWorkGraph, verbUnitInput, workGraphId, workGraphInput, writeBodyHandoff, writeVerbUnitReceipt, type VerbUnitPick } from './child-work-graph.js';
import {
  elanWorkdirBody, elanWorkdirRefusalLine, loadElanWorkdirPolicy, materializeElanWorkdir,
  resolveCurrentElanWorkdir, validateElanWorkdirContract, withContractEln,
  type ElanWorkdirContract, type ElanWorkdirPolicy,
} from './workdir-contract.js';

import { batchCommitterName, ensureCapsuleCommit, withCapsuleBase, capsuleCheckouts, handbackArtifacts, nestedWorktrees, prBranchCheckout, salvageAndRemoveCapsuleWorktree, CAPSULE_MERGE_LIMIT_MS } from './fleet-child-harness-worktree.js';
import { requireLiveCapsuleBrain, rideBrain } from './fleet-capsule-brain.js';
import { RUN_REPORT_ID_ENV, RUN_REPORT_ROOT_ENV } from './run-report-outbox.js';

export { capsuleCheckouts, handbackArtifacts, nestedWorktrees, prBranchCheckout } from './fleet-child-harness-worktree.js';

/** A repair's explicit PR comparison pin outranks the dispatch snapshot; otherwise a newer dispatch main can poison repair ancestry. */
/** Explain only an observed no-PR selection; a handoff is not evidence of shipment. */
export function worktreeDeliveryReason(argv: readonly string[], selected: { repair: boolean; ship: boolean; selfChecked: boolean }): string | null {
  if (!argv.includes('--no-open-pr')) return null;
  if (selected.repair && selected.ship) return 'existing PR repair: local handoff to HQ is next; HQ shipment to the existing PR branch awaits';
  if (selected.repair) return 'existing PR repair: push the repair to the existing PR branch';
  if (selected.ship) return 'local handoff to HQ is next; HQ shipment and PR creation await';
  if (selected.selfChecked) return 'self-check: the outer walk checks the work and handles PR creation';
  return null;
}

export function capsuleRepairComparisonBase(repair: boolean, dispatchedHead: string | undefined, comparison: string | undefined): string | undefined {
  return repair ? comparison || dispatchedHead : dispatchedHead || comparison;
}

/** Missing, malformed, and non-boolean policy values retain the existing checks. */
export function capsuleOuterChecksOnly(path: string): boolean {
  try { return parseYaml(readFileSync(path, 'utf8'))?.drivers?.['child-harness']?.capsule_outer_checks_only === true; }
  catch { return false; }
}

/** The git and process operations the driver needs — production: real git / ps; a test universe may wrap them. */
export interface ChildHarnessHost {
  git(cwd: string, args: readonly string[], timeoutMs?: number, env?: Readonly<Record<string, string>>): string;
  /** `env` is the child's COMPLETE env (the workdir contract's sanitized env ⊕ the harness policy line) — never merged with this process's. */
  start(argv: readonly string[], cwd: string, env: Readonly<Record<string, string>>): ChildProcess;
  rssBytes(pid: number): number | null;
  /** The host's workspace process probe; an unreadable answer must remain false. Defaults to the real host probe. */
  workspaceQuiet?(folder: string, seconds: number): Promise<boolean>;
  /** The same with the part type checks hold. */
  treeRss?(pid: number): { bytes: number; checkBytes: number } | null;
  /** CHILD-HARNESS-DONE-NEEDS-ARTIFACT: does PR `ref` (number) exist for `repo`? true · false · null (cannot check). Optional —
   *  a host without it cannot verify (null). */
  prExists?(ref: string, repo: string): boolean | null;
  /** CHILD-HARNESS-SALVAGE-PUSH: open a PR from `head` (already pushed; draft unless `draft: false`) — the PR URL, or throws. Optional — a host without
   *  it never salvage-pushes (the patches are saved as before). */
  openDraftPr?(cwd: string, pr: { readonly head: string; readonly base: string; readonly title: string; readonly body: string; readonly draft?: boolean }): string;
  /** CHILD-HARNESS-REPAIR-ON-PR-BRANCH: the PR a repair goal names — its branch · head · state (null = cannot read). Optional —
   *  a host without it refuses a repair goal at spawn (never guesses the branch). */
  prHead?(pr: number, repo: string): RepairPrHead | null;
  /** A repair read keeps GitHub's failure response; terminal means a confirmed missing PR or a governor refusal. */
  repairPrHead?(pr: number, repo: string): { view: RepairPrHead | null; error?: string; terminal?: boolean };
  /** CAPSULE-RULES-GATE-BEFORE-PR: the rules step's operations in checkout `cwd`. Optional — a host without it never runs the gate. */
  rulesGateOps?(cwd: string, policy: RulesGatePolicy): RulesGateOps;
}

export function readRepairPrHead(pr: number, repo: string, run: typeof runGhCliWithResult = runGhCliWithResult): { view: RepairPrHead | null; error?: string; terminal?: boolean } {
  try {
    const r = run(['pr', 'view', String(pr), '--json', 'headRefName,headRefOid,state,isCrossRepository,baseRefOid'], { cwd: repo, timeoutMs: 30_000 });
    if (!r.ok) {
      const error = r.stderr.toString().trim() || r.stdout.toString().trim() || r.refused || `GitHub read failed (exit ${r.exitCode})`;
      return { view: null, error, terminal: !!r.refused || /no pull requests? found|could not resolve to a pullrequest/i.test(error) };
    }
    const body = r.stdout.toString().trim();
    let j: { baseRefOid?: string; headRefName?: unknown; headRefOid?: unknown; state?: unknown; isCrossRepository?: unknown };
    try { j = JSON.parse(body); } catch { return { view: null, error: `invalid GitHub response: ${body || '(empty)'}` }; }
    if (!j || typeof j.headRefName !== 'string' || typeof j.headRefOid !== 'string' || typeof j.state !== 'string') return { view: null, error: `invalid GitHub response: ${body || '(empty)'}` };
    return { view: { base: j.baseRefOid, branch: j.headRefName, head: j.headRefOid, state: j.state, crossRepository: j.isCrossRepository === true } };
  } catch (e) { return { view: null, error: String(e) }; }
}

function formatGitExecError(error: unknown, args: readonly string[]): Error {
  const err = error instanceof Error ? error : new Error(String(error));
  const execErr = error as { stdout?: string | Buffer | null; stderr?: string | Buffer | null; status?: number | null; code?: string };
  const stdout = typeof execErr?.stdout === 'string' ? execErr.stdout.trim() : Buffer.isBuffer(execErr?.stdout) ? execErr.stdout.toString('utf8').trim() : '';
  const stderr = typeof execErr?.stderr === 'string' ? execErr.stderr.trim() : Buffer.isBuffer(execErr?.stderr) ? execErr.stderr.toString('utf8').trim() : '';
  const baseMessage = err.message.trimEnd();
  const parts: string[] = [];
  if (baseMessage) parts.push(baseMessage);
  if (stderr && !baseMessage.includes(stderr)) parts.push(stderr);
  if (stdout && !baseMessage.includes(stdout)) parts.push(stdout);
  if (parts.length === 0 || (!stderr && !stdout && (baseMessage === '' || baseMessage === 'Error'))) {
    parts.push(`git ${args.join(' ')} failed${typeof execErr?.status === 'number' ? ` (exit ${execErr.status})` : ''}`);
  }
  const enriched = new Error(parts.join('\n'), { cause: error });
  return Object.assign(enriched, {
    stdout: execErr?.stdout,
    stderr: execErr?.stderr,
    status: execErr?.status,
    code: execErr?.code,
  });
}

export const realChildHarnessHost: ChildHarnessHost = {
  // A new worktree writes 20,000 files: eight checkout workers take a third of the time of one.
  git: (cwd, args, timeoutMs, env) => {
    try {
      return execFileSync('git', ['-C', cwd, ...(args[0] === 'worktree' && args[1] === 'add' ? ['-c', 'checkout.workers=8'] : []), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs, env: { ...process.env, ...env } });
    } catch (error) {
      throw formatGitExecError(error, args);
    }
  },
  start: startChildHarnessProcess,
  prExists(ref, repo) {
    // through the one gh door (governor · retry · budget) — never a direct gh child
    try {
      const r = runGhCliWithResult(['pr', 'view', ref, '--json', 'number', '-q', '.number'], { cwd: repo, timeoutMs: 30_000 });
      if (r.ok) return true;
      if (r.refused) return null;
      // gh answered «no such PR» → false · anything else (gh missing · offline · auth) → cannot check
      return /no pull requests? found|could not resolve to a pullrequest|not found/i.test(r.stderr.toString()) ? false : null;
    } catch { return null; }
  },
  openDraftPr(cwd, pr) {
    // through the one gh door — never a direct gh child
    const r = runGhCliWithResult(['pr', 'create', ...(pr.draft === false ? [] : ['--draft']), '--head', pr.head, '--base', pr.base, '--title', pr.title, '--body', pr.body], { cwd, timeoutMs: 60_000 });
    const url = r.stdout.toString().trim().split('\n').filter(Boolean).at(-1) ?? '';
    if (!r.ok || !/\/pull\/\d+/.test(url)) throw new Error(`gh pr create failed (exit ${r.exitCode}${r.refused ? ` · ${r.refused}` : ''}): ${r.stderr.toString().trim().split('\n')[0] ?? ''}`);
    return url;
  },
  prHead(pr, repo) {
    // through the one gh door — never a direct gh child
    try {
      const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'headRefName,headRefOid,state,isCrossRepository,baseRefOid'], { cwd: repo, timeoutMs: 30_000 });
      if (!r.ok) return null;
      const j = JSON.parse(r.stdout.toString()) as { baseRefOid?: string; headRefName?: unknown; headRefOid?: unknown; state?: unknown; isCrossRepository?: unknown };
      return typeof j.headRefName === 'string' && typeof j.headRefOid === 'string' && typeof j.state === 'string'
        ? { base: j.baseRefOid, branch: j.headRefName, head: j.headRefOid, state: j.state, crossRepository: j.isCrossRepository === true } : null;
    } catch { return null; }
  },
  repairPrHead: readRepairPrHead,
  rulesGateOps: liveRulesGateOps,
  rssBytes(pid) {
    try {
      return processTreeRssBytes(pid, execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' }));
    } catch { return null; }
  },
  treeRss(pid) {
    try { return processTreeRss(pid, execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,args='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })); } catch { return null; }
  },
};

interface Capsule {
  readonly id: string;
  readonly member?: UnionMember;
  /** The source repo (null = a plain body: it works in its own contract dir, no git — ELAN-BODY-NO-GIT-WORKDIR). */
  readonly repo: string | null;
  /** The dir the body runs in: its worktree, or a plain body's own work dir under the run (never removed — it is the run's record). */
  readonly worktree: string;
  readonly plain: boolean;
  readonly salvageDir: string;
  /** The commit the capsule's worktree started from — salvage lists only commits after it (never the remote-tracking refs, which go stale). */
  readonly baseSha: string;
  /** This body's workdir contract (universe · eln · env · cleanup) — what the envelope records. */
  readonly workdir: ElanWorkdirContract;
  /** The turn process running now (null between turns and after the end). */
  current: ChildProcess | null;
  /** Every turn's stdout, in order (collect's tail). */
  out: string;
  /** agent = the continue loop · graph = one process walks the harness graph. */
  readonly engine: ChildHarnessEngine;
  /** Set by stop — no further turn starts. */
  stopReason: string | null;
  /** The stop of the running turn's process tree (null = no stop, or nothing ran). */
  treeStop: Promise<TerminateTreeResult> | null;
  bodyAbort: AbortController;
  phaseClock: { graphId: string; launchedAt: number; measureAfterMs: number; runId?: string } | null;
  /** The loop's end — set once, after the last turn's process exited. */
  end: ChildHarnessContinueResult | null;
  code?: import('./code-deliverable.js').CodeDeliverable;
  pid?: number;
  outputPr: string | null;
  /** The last answer of a body asked to repair a refused push. */
  lastReply?: string;
  reportReply?: boolean;
  brains?: ChildHarnessContinueResult['brains'];
  timeoutSalvageFailure: { readonly path: string; readonly reason: string } | null;
  /** HETERO-M1-WORKGRAPH-RUNTIME: the plain body's elanous/handoff@1 manifest (null = none written). */
  handoff: HandoffReference | null;
  peakRssBytes: number | null;
  ended: Promise<ChildHarnessContinueResult>;
}

/** The one line a supervisor reads for a capsule that did not finish: state · reason · turns · session · last reply. */
export function childHarnessIncompleteSummary(end: ChildHarnessContinueResult): string {
  const lines = end.reply.trim().split('\n').filter((l) => l.trim());
  const verdictLine = lines.find((line) => /\bverdict\s*=\s*(?:needs-decompose|indivisible|needs-design)\b/i.test(line));
  const first = lines[0] ?? '';
  const bareVerdict = first.match(/^\s*(needs-decompose|indivisible|needs-design)\b/i);
  const clockLine = lines.find(line => /^CHILD_CLOCK_(?:CONTINUE|LOCAL)\b/.test(line));
  const noChangeLine = [...lines].reverse().find(line => /^CAPSULE_NO_CHANGE\b/.test(line));
  const bodyLines = lines.filter(line => !runtimeLine(line) && !/^CHILD_CLOCK_(?:CONTINUE|LOCAL)\b/.test(line) && !/^(?:CAPSULE_NO_CHANGE\b|CHILD_RESULT\s+\S+\s+pr=none\s+implement-abort=|started-from=|handoff \/)/.test(line) && !(noChangeLine && /^(?:graph \S+ · engine |(?:failed node .*?: )?implement-abort=[a-z-]+(?:\s|$))/u.test(line)));
  const last = bodyLines.at(-1) ?? '';
  // The end line says that the body stopped; its verdict, on a line before, is the word the goal is sorted by.
  const answer = verdictLine && /^CHILD_HARNESS_END\b/u.test(last) ? verdictLine : last;
  // A-SILENT-NO-CHANGE-KEEPS-THE-STEPS-WORDS (12-31: five of eight real «no change» ends of one hour said «no body answer»). The
  // step that stopped says why on its own line, «… implement-abort=no-diff · aborted: <words>». That line is left out above as the
  // graph's own note, and with it went the only words there were (a brain that is not set up, a goal that is already true). When
  // the body left no other line, the words after «aborted:» are the answer. «no changes» alone is the step's own empty word, no answer.
  const stepSaid = noChangeLine && !answer ? [...lines].reverse().map(line => /^(?:failed node .*?: )?implement-abort=[a-z-]+ · aborted: (.+)$/u.exec(line)?.[1]?.trim()).find(said => !!said && !/^no changes?\.?$/iu.test(said)) ?? '' : '';
  const explanationLine = lines.findIndex(line => line.includes('implementation explanation:'));
  const implementationExplanation = explanationLine >= 0
    ? (() => {
      const explanation = lines.slice(explanationLine)
        .filter(line => !runtimeLine(line) && !line.startsWith('CHILD_CLOCK_CONTINUE') && !line.startsWith('CHILD_CLOCK_LOCAL'))
        .join('\n');
      const prefix = 'implementation explanation:';
      const prefixAt = explanation.indexOf(prefix);
      return `${prefix} ${explanation.slice(prefixAt + prefix.length).trimStart()}`;
    })()
    : null;
  const selected = noChangeLine
    ? (implementationExplanation || answer || stepSaid)
    : (verdictLine ?? implementationExplanation ?? (bareVerdict ? `verdict=${bareVerdict[1]} · ${first}` : last));
  const budgetDetail = [...lines].reverse().find(line => line.startsWith('Implementation detail: '));
  const extraDetail = budgetDetail && budgetDetail !== selected ? ` · ${budgetDetail}` : '';
  const reply = noChangeLine ? `${selected ? ` · last reply: ${selected}` : ' · no body answer'}${extraDetail}\n${noChangeLine}` : `${selected ? ` · last reply: ${selected}` : ''}${extraDetail}`;
  return `incomplete ${end.state} · ${end.reason} · turns ${end.turns} · session ${end.sessionId ?? 'none'}${reply}${clockLine ? `\n${clockLine}` : ''}`;
}

/** The child-harness driver also answers its structured end (`{state, turns, reason, sessionId, reply}`) once it ended. */
export interface ChildHarnessFleetDriver extends FleetDriver {
  end(ref: string): ChildHarnessContinueResult | null;
  handoff(ref: string): HandoffReference | null;
}

export interface CapsuleBodyInput {
  /** The conductor's id of this goal: what the body names when it asks RUN-DOCTOR (ask-doctor.ts). */
  readonly goalId?: string;
  readonly overlay?: { view: import('./capsule-workspace-view.js').CapsuleView; recordMount: (path: string, active?: boolean) => void };
  readonly goal: string;
  readonly workdir: ElanWorkdirContract;
  readonly cwd: string;
  readonly signal: AbortSignal;
  /** What the delivery still lacks after the body ended its turn, or null when it is complete. */
  /** `more.open` = the body can be asked once more after this answer. */
  readonly unfinished?: (reply: string, more?: { readonly open: boolean }) => string | null | Promise<string | null>;
  /** How many more times the same session may be asked to finish. */
  readonly continues?: number;
  /** All extra turns, while the folder keeps changing. Absent = `continues`. */
  readonly most?: number;
  /** The parent's push was refused: ask this finished session to repair the checkout instead of starting a new one. */
  readonly repair?: { readonly sessionId: string; readonly feedback: string };
}

export interface ChildHarnessDriverOptions {
  /** Filesystem capability seam; production requires a real CoW clone (no silent full copy). */
  readonly cloneWorkspace?: CloneTree;
  /** An in-process body shares the capsule workspace and delivery lifecycle. It must settle after abort. */
  readonly runBody?: (input: CapsuleBodyInput) => Promise<ChildHarnessContinueResult>;
  /** Who is asked once when the open rows of a body stop moving — default: RUN-DOCTOR over the relay. */
  readonly askDoctor?: AskDoctor;
  /** The continue block — default: read from graphs/policies/worker-fleet.yaml at spawn. */
  readonly continueSettings?: ChildHarnessContinueSettings;
  readonly policyPath?: string;
  /** The workdir contract policy — default: graphs/policies/elan-workdir.yaml. */
  readonly workdirPolicy?: ElanWorkdirPolicy;
  /** The engines map ⊕ graph engine block — default: read from graphs/policies/worker-fleet.yaml at spawn. */
  readonly engineSettings?: ChildHarnessEngineSettings;
  /** The graph engine's terminal_status (terminal → done | failed) — default: read from the declared graph YAML. */
  readonly graphTerminals?: Readonly<Record<string, 'done' | 'failed'>>;
  /** The graph engine's node id → kind (the distribution's key) — default: read from the declared graph YAML. */
  readonly graphNodeKinds?: Readonly<Record<string, string>>;
  /** CHILD-HARNESS-SALVAGE-PUSH policy — default: read from graphs/policies/worker-fleet.yaml · null = never salvage-push. */
  readonly salvagePushPolicy?: SalvagePushPolicy | null;
  readonly now?: () => Date;
  /** CHILD-HARNESS-PREGATE-FROM-HOST: after a `done` capsule with commits past its base — pregate on this host · PASS → PR ready.
   *  Default = graphs/policies/pregate-host-spread.yaml `capsule_self_host` (skips on hosts it does not name) · null = off. */
  readonly afterDone?: ((worktree: string, headSha: string) => Promise<CapsulePregateOutcome>) | null;
  /** CHILD-HARNESS-REPAIR-ON-PR-BRANCH policy — default: read from graphs/policies/worker-fleet.yaml (only for a repair goal). */
  readonly repairTargetPolicy?: RepairTargetPolicy;
  /** Simulation transport for the source host's repo. */
  readonly recoverySource?: (host: string) => string;
  /** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ①: does this run's committed repair go to the PR branch? Default = repairPushStage (a done
   *  run ⊕ the policy's push_on_terminal stages). A seam for the proof scene's mutation (the old «done only» rule) — never set live. */
  readonly repairPushDecision?: (end: ChildHarnessContinueResult, policy: RepairTargetPolicy) => boolean;
  /** #47545: the auto-repair push mark (trailer ⊕ value) — default: land-review-hold.yaml require_review.absence_excludes_repair_push ·
   *  null = unreadable → nothing is pushed (an unmarked auto push would pass the review door inside the absence window). */
  readonly repairMark?: { readonly trailer: string; readonly value: string } | null;
  /** CAPSULE-RULES-GATE-BEFORE-PR policy — default: read from graphs/policies/worker-fleet.yaml · null = never gate. */
  readonly rulesGatePolicy?: RulesGatePolicy | null;
  /** BODY-RUNS-THE-REFUSING-RATCHETS policy — default: body_check of graphs/policies/capsule-rules-gate.yaml · null = no such check. */
  readonly bodyCheckPolicy?: BodyCheckPolicy | null;
  /** hetero-body@1 contract — default: graphs/contracts/hetero-body.yaml (read only for a plain body). */
  readonly heteroContract?: HeteroBodyContract;
  /** completion → its default composition when graphs/work/<completion>.yaml is missing — default: task-hand DEFAULT_HANDS. */
  readonly workGraphFallback?: (completion: string) => string | null;
  /** CHILD-HARNESS-VERB-UNITS: verb → its standalone unit — default: the shipped verb catalog (graphs/units/verbs/verbs.yaml). */
  readonly verbUnitOf?: (verb: string) => VerbUnitPick | null;
  /** SPOT-SHIP-VIA-HQ policy — default: read from graphs/policies/worker-fleet.yaml · null = never ship mode. */
  readonly shipToHqPolicy?: ShipToHqPolicy | null;
  /** SPOT-WORK-CHECKPOINT-TO-HQ: the checkpoint policy of a ship-mode capsule — default: graphs/policies/spot-checkpoint.yaml · null = off */
  readonly spotCheckpointPolicy?: SpotCheckpointPolicy | null;
  /** SUBAGENT-RESULT-SECURITY: the security table's file · absent = the shipped one. */
  /** BODY-WRAP: walk graphs/goal-flow/body-wrap.yaml after a refused push. Absent = the ops-value. */
  readonly bodyWrap?: boolean;
  /** Scenes only: how the check node runs a scene (default: a process in a copy of the folder). */
  /** One question to a brain, without a tool: the body's own (`other` false) or one of another company. Default: a turn of the body's own runtime. */
  readonly askBrain?: (prompt: string, ms: number, other: boolean) => Promise<string | null>;
  readonly checkRun?: CheckRun;
  /** Scenes only: the policy the walk reads (default graphs/policies/body-wrap.yaml). */
  readonly wrapPolicy?: typeof loadWrapPolicy;
  readonly security4PolicyPath?: string;
  /** The read-only copy of the repository a body that only answers looks into — default: the snapshot pool of this server. */
  readonly acquireSnapshot?: (repo: string, base: string, stateRoot: string) => Promise<SnapshotLease>;
  /** SPOT-WORK-CHECKPOINT-TO-HQ: the interruption-notice read — default: EC2 IMDSv2 spot/instance-action */
  readonly interruptionPoll?: () => Promise<InterruptionNotice | null>;
  /** the env ship mode is read from — default: this process's (the conductor launched `eln fleet batch` with it) */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** stop's grace between SIGTERM and SIGKILL — default: graphs/policies/process-terminate.yaml `grace_ms`. */
  readonly stopGraceMs?: number;
}

function hasSingleVerifyHowBlock(goal: string): boolean {
  const markers = goal.match(/<!--\s*\/?verify_how\s*-->/gu);
  if (markers?.length !== 2) return false;

  const block = /^<!-- verify_how -->[ \t]*\r?$([\s\S]*?)^<!-- \/verify_how -->[ \t]*\r?$/mu.exec(goal);
  return Boolean(block?.[1]?.trim());
}

/** CELL-SPLITTER-THROUGH-DOOR (r1 must 2): why a split child's «done» PR does not carry its proof shards · null = every shard is in
 *  the PR head's tree. The head = the host's PR read (`prHead`). r2: without it, the reply's pushed `sha` counts only when the PR ref
 *  itself (`git ls-remote origin refs/pull/<n>/head`) names that same commit — a sha the child merely says is never trusted. A head
 *  object this checkout lacks is fetched once (`pull/<n>/head`) · a head that cannot be confirmed or read is a gap. */
export function splitShardGap(shards: readonly string[], reply: string, outputPr: string | null, repo: string, host: Pick<ChildHarnessHost, 'git' | 'prHead'>, ownFolder: string | null = null): string | null {
  const prNo = Number(outputPr?.split('#').at(-1) ?? prRefInReply(reply) ?? 0);
  // A body whose work leaves through HQ opens no pull request itself: its shards are read in the commit of its own folder, the one HQ ships.
  if (ownFolder && !(prNo > 0)) {
    try {
      const own = host.git(ownFolder, ['ls-tree', '-r', '--name-only', 'HEAD', '--', ...shards]).split('\n').map((l) => l.trim());
      const absent = shards.filter((f) => !own.includes(f));
      return absent.length ? `split child commit is missing its proof shards: ${absent.join(', ')}` : null;
    } catch { return `split child commit unreadable — proof shards unverified: ${shards.join(', ')}`; }
  }
  let head: string | null = null;
  try { head = prNo > 0 && host.prHead ? host.prHead(prNo, repo)?.head ?? null : null; } catch { head = null; }
  if (!head) {
    const kept = prNo <= 0 ? reply.match(/\bCAPSULE_KEPT\s+\S+\s+branch=([A-Za-z0-9._/-]+)\s+head=([0-9a-f]{7,40})\b/i) : null;
    if (kept && !kept[1]!.startsWith('-') && !kept[1]!.includes('..')) {
      const branch = kept[1]!;
      const keptHead = kept[2]!.toLowerCase();
      let refHead = '';
      try { refHead = host.git(repo, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`]).trim().toLowerCase(); } catch { refHead = ''; }
      if (!/^[0-9a-f]{40}$/.test(refHead) || !refHead.startsWith(keptHead)) {
        return `split child PR head unconfirmed (no PR read · no matching kept capsule head for ${branch}) — proof shards unverified: ${shards.join(', ')}`;
      }
      head = refHead;
    } else {
      const claimed = reply.match(/\bsha\s+([0-9a-f]{7,40})\b/i)?.[1]?.toLowerCase() ?? null;
      if (!claimed || prNo <= 0) return `split child PR head unconfirmed (no PR read · no PR ref to check a reply sha against) — proof shards unverified: ${shards.join(', ')}`;
      let ref = '';
      try { ref = host.git(repo, ['ls-remote', 'origin', `refs/pull/${prNo}/head`]).trim().split(/\s+/)[0]?.toLowerCase() ?? ''; } catch { ref = ''; }
      if (!/^[0-9a-f]{40}$/.test(ref)) return `split child PR #${prNo} head unconfirmed (no PR read · refs/pull/${prNo}/head unreadable) — proof shards unverified: ${shards.join(', ')}`;
      if (!ref.startsWith(claimed)) return `split child reply sha ${claimed.slice(0, 12)} is not the PR #${prNo} head ${ref.slice(0, 12)} — proof shards unverified: ${shards.join(', ')}`;
      head = ref;
    }
  }
  const at = head;
  const tree = (): string[] => host.git(repo, ['ls-tree', '-r', '--name-only', at, '--', ...shards]).split('\n').map((l) => l.trim()).filter(Boolean);
  let present: string[];
  try { present = tree(); } catch {
    try { if (prNo > 0) host.git(repo, ['fetch', '-q', 'origin', `pull/${prNo}/head`]); present = tree(); }
    catch { return `split child PR head ${at.slice(0, 12)} unreadable — proof shards unverified: ${shards.join(', ')}`; }
  }
  const missing = shards.filter((f) => !present.includes(f));
  return missing.length ? `split child PR ${prNo > 0 ? `#${prNo} ` : ''}head ${at.slice(0, 12)} is missing its proof shards: ${missing.join(', ')}` : null;
}

export function createChildHarnessFleetDriver(host: ChildHarnessHost = realChildHarnessHost, options: ChildHarnessDriverOptions = {}): ChildHarnessFleetDriver {
  const workspace = createChildWorkspaceLadder(host.git.bind(host), options.cloneWorkspace);
  host = { ...host, git: workspace.git };
  const capsules = new Map<string, Capsule>();

  return {
    id: 'child-harness',

    async spawn(input, policy: FleetDriverPolicy, emit, fleetPolicy, onPid) {
      const workspaceSpawnStarted = performance.now();
      const params = input.params ?? {};
      const member = params.unionMember === undefined ? undefined : unionMember(params.unionMember);
      const memberBrief = unionMemberBrief(member);
      const paramRepo = typeof params.repo === 'string' && isAbsolute(params.repo) ? params.repo : null;
      if (!input.goal) throw new Error('a child harness needs a goal');
      if (!policy.workspaceDir || !policy.salvageDir) throw new Error('worker-fleet policy: child-harness workspace_dir and salvage_dir are required');
      // ── the workdir contract: the parent's run contract (params.workdir) or this process's, resolved once here ──
      const wpolicy = options.workdirPolicy ?? loadElanWorkdirPolicy();
      const given = params.workdir as ElanWorkdirContract | undefined;
      const universeEnv = options.env ?? process.env;
      // A patched test/sim universe is materialized by its launcher; its private HEAD is not fetchable.
      const dispatchedHead = universeEnv.ELANOUS_UNIVERSE_PATCH_HASH ? undefined : universeEnv.ELANOUS_UNIVERSE_HEAD_SHA;
      const baseRef = typeof params.base === 'string' && params.base ? params.base : given?.base?.sha || dispatchedHead || 'HEAD';
      const runRaw: ElanWorkdirContract = given && typeof given === 'object'
        ? given
        : resolveCurrentElanWorkdir({ run: typeof params.elan === 'string' ? params.elan : `fleet-${input.owner}`, repo: paramRepo, base: { ref: baseRef, sha: null },
          worktreeRoot: policy.workspaceDir, salvageRoot: policy.salvageDir }, wpolicy);
      // the driver fills only its own declared layout into a contract that has none — never the universe / eln / env
      const runRepo = runRaw.repo ?? paramRepo;
      const run: ElanWorkdirContract = {
        ...runRaw, repo: runRepo,
        worktreeRoot: runRaw.worktreeRoot ?? (runRepo ? join(runRepo, policy.workspaceDir) : null),
        salvageRoot: runRaw.salvageRoot ?? (runRepo ? join(runRepo, policy.salvageDir) : null),
      };
      const policyPath = options.policyPath ?? workerFleetPolicyPath();
      const outerChecksOnly = capsuleOuterChecksOnly(policyPath);
      const engineSettings = options.engineSettings ?? loadChildHarnessEngineSettings(policyPath);
      // ELAN-DOCUMENT-BODY: the generic body selector — the Elan's declared deliverable kind picks its body runtime from the policy
      // (a document/data/media Elan grows a document body: no PR, no GitHub). An undeclared kind is refused, never guessed.
      const kind = typeof params.deliverable === 'string' ? params.deliverable : null;
      const codeVerb = !!params.verb && !!kind && engineSettings.deliverableRuntime[kind] !== undefined
        && (engineSettings.doneArtifact.runtime[engineSettings.deliverableRuntime[kind]!] ?? engineSettings.doneArtifact.agent) !== 'envelope';
      if (codeVerb && params.repairPr) throw new Error('A CODE verb returns a branch, not a PR repair');
      // A question about the repository (repo:read) that asks for words: the work-graph units have no repository, so research looked on the web and
      // verify looked for a change, and both ended empty after seconds (12-29). The agent answers it from a read-only copy, with file tools only.
      const reads = !!kind && !codeVerb && !options.runBody && !params.repairPr && typeof params.runtime !== 'string' && Array.isArray(params.isolationTags) && params.isolationTags.includes('repo:read');
      const selected = codeVerb || reads ? engineSettings.codeVerbRuntime : kind ? engineSettings.deliverableRuntime[kind] : undefined;
      if (kind && !selected && typeof params.runtime !== 'string') throw new Error(`deliverable kind ${kind} has no body runtime (graphs/policies/worker-fleet.yaml drivers.child-harness.deliverable_runtime: ${Object.keys(engineSettings.deliverableRuntime).join(' · ') || 'empty'})`);
      // CHILD-HARNESS-REPAIR-ON-PR-BRANCH: a goal that names the open PR it repairs runs the declared repair runtime, on that PR's head
      const repairPr = typeof params.repairPr === 'number' && Number.isSafeInteger(params.repairPr) && params.repairPr > 0 ? params.repairPr : null;
      const repairPolicy = repairPr !== null ? (options.repairTargetPolicy ?? loadRepairTargetPolicy(policyPath)) : null;
      const asked = repairPolicy ? repairPolicy.runtime : typeof params.runtime === 'string' ? params.runtime : selected ?? policy.defaultRuntime;
      const launchEnv = options.env ?? process.env;
      const shipPolicy = options.shipToHqPolicy !== undefined ? options.shipToHqPolicy : loadShipToHqPolicy(policyPath);
      // A union member on a server that hands its work to HQ stops at the commit (12-23: three finished slices ended as blocked, one server pushed by itself).
      const checkSlice = codeVerb && isShipMode(shipPolicy, launchEnv) ? keepCodeDeliverable : validateCodeDeliverable;
      const ship = !codeVerb && isShipMode(shipPolicy, launchEnv) && (repairPolicy || asked === shipPolicy!.from) ? shipPolicy : null;
      const bundled = ship && repairPolicy ? launchEnv.ELANOUS_REPAIR_HEAD : undefined;
      if (ship && repairPolicy && !bundled) throw new Error('missing HQ repair bundle head');
      const runtime = ship && !repairPolicy ? ship.runtime : asked;
      const argv = runtime ? policy.runtimes[runtime] : undefined;
      if (!argv || argv.length === 0) throw new Error(`no child-harness runtime ${runtime ?? '(none)'}`);
      const doneArtifact = codeVerb ? null : reads ? 'envelope' as const : engineSettings.doneArtifact.runtime[runtime!] ?? engineSettings.doneArtifact.agent;
      const engine = childHarnessEngineFor(engineSettings, runtime!);
      const codeRoot = dirname(dirname(dirname(policyPath)));
      // HETERO-M1-WORKGRAPH-RUNTIME: a plain body reads the hetero-body contract (handoff · salvage) · the contract's runtime walks the
      // completion's work graph (params.completion wins over the deliverable kind · a missing file → the completion's default composition)
      const hetero = reads ? null : codeVerb || doneArtifact === 'envelope' ? (options.heteroContract ?? loadHeteroBodyContract()) : null;
      let workGraph: string | null = null;
      let verbUnit: VerbUnitPick | null = null;
      const verbParam = typeof params.verb === 'string' && params.verb ? params.verb : null;
      if (verbParam && !codeVerb && !reads && !(hetero && runtime === hetero.workGraph.runtime)) throw new Error(`verb ${verbParam} needs the plain work-graph runtime, not ${runtime}`);
      if (hetero && runtime === hetero.workGraph.runtime) {
        const fallbackOf = options.workGraphFallback ?? await (async () => {
          const { DEFAULT_HANDS } = await import('../task-agent/task-hand.js');
          return (completion: string) => (DEFAULT_HANDS as Record<string, { composition: string } | undefined>)[completion]?.composition ?? null;
        })();
        const verbUnitOf = options.verbUnitOf ?? await (async () => {
          const { shippedVerbCatalog, standaloneVerbUnit } = await import('../graph-runner/verb-catalog.js');
          return (verb: string) => { const { catalog } = shippedVerbCatalog(); return catalog ? standaloneVerbUnit(catalog, verb) : null; };
        })();
        const pick = pickWorkGraph(hetero, { completion: typeof params.completion === 'string' ? params.completion : null, deliverable: kind, verb: verbParam },
          codeRoot, fallbackOf, existsSync, verbUnitOf);
        if (!pick.ok) throw new Error(pick.refused);
        workGraph = pick.path;
        verbUnit = pick.verb ?? null;
      }
      const runGraphFile = workGraph ?? engineSettings.graph;
      // the graph engine judges its end by the graph's own terminals — read before anything starts (no graph = refused spawn)
      const terminals = engine === 'graph' ? (options.graphTerminals ?? graphTerminalStatus(runGraphFile, codeRoot)) : null;
      const nodeKinds = engine === 'graph' ? (options.graphNodeKinds ?? graphNodeKinds(runGraphFile, codeRoot)) : null;
      const graphId = workGraph ? workGraphId(workGraph, codeRoot) : basename(engineSettings.graph).replace(/\.ya?ml$/, '');
      const settings = engine === 'agent' || options.runBody ? (options.continueSettings ?? loadChildHarnessContinueSettings(policyPath)) : null;
      const { cap, most, bound } = settings ? childHarnessContinueCap(settings, parseChildHarnessBudget(input.budget)) : { cap: 0, most: 0, bound: 'graph engine — one run to a terminal' };
      const id = randomUUID().slice(0, 12);
      // ELAN-BODY-NO-GIT-WORKDIR (12-04 installed build aws2: every demo and research-brief body was refused «run inside a git checkout»
      // in a plain folder): a body whose «done» is an envelope (document · data · media) works in its own contract dir — no repo, no
      // worktree, no git call. Only a PR body (code) checks out a worktree of the repo.
      const plain = doneArtifact === 'envelope' && !options.runBody;
      if (repairPolicy && plain) throw new Error(`repair runtime ${runtime} is a document body — a PR repair needs a checkout`);
      const body = elanWorkdirBody(run, id, plain ? { worktree: false } : {});
      const verdict = validateElanWorkdirContract(body, {
        scope: plain ? 'plain' : 'body', policy: wpolicy, exists: existsSync,
        liveWorktrees: [...capsules.values()].filter((c) => !c.end).map((c) => c.worktree),
        ...(options.runBody && body.env.ELANOUS_BRAIN_RELAY_TOKEN?.startsWith('ebp_') ? { extraEnv: ['ELANOUS_BRAIN_RELAY_TOKEN'] } : {}),
      });
      if (!verdict.ok) throw new Error(elanWorkdirRefusalLine(verdict));
      const repo = plain ? null : body.repo!;
      const worktree = plain ? join(dirname(body.body!.artifactsDir), 'work') : body.body!.worktree!;
      // the repair target: the PR as GitHub has it now (open · same repo) and its branch fetched — before anything is materialized
      let repair: RepairTarget | null = null;
      let recovered: string | undefined;
      let recoverySource: { host: string; branch: string; head: string } | undefined;
      let comparison: string | undefined;
      if (repairPolicy && repairPr !== null && repo) {
        let view: RepairPrHead | null = null;
        let readError = '';
        if (!bundled) {
          for (let attempt = 0; attempt < repairPolicy.prReadAttempts; attempt++) {
            let result: { view: RepairPrHead | null; error?: string; terminal?: boolean };
            try { result = host.repairPrHead ? host.repairPrHead(repairPr, repo) : { view: host.prHead?.(repairPr, repo) ?? null }; }
            catch (e) { result = { view: null, error: String(e) }; }
            view = result.view;
            readError = result.error ?? '';
            if (view || result.terminal) break;
          }
        }
        comparison = bundled ? launchEnv.ELANOUS_REPAIR_BASE : view?.base;
        const t = repairTargetOf(repairPr, bundled
          ? { branch: `capsule-base/${bundled}`, head: bundled, state: 'OPEN', crossRepository: false }
          : view ?? null);
        if ('refused' in t) throw new Error(`${t.refused}${readError ? `: ${readError}` : ''}`);
        if (bundled) {
          if (host.git(repo, ['rev-parse', '--verify', `refs/heads/${t.target.branch}`]).trim() !== bundled) throw new Error('HQ bundle head mismatch');
        }
        const pinnedMain = capsuleRepairComparisonBase(true, dispatchedHead, comparison);
        if (!pinnedMain) throw Error('git worktree base sync failed — repair base SHA missing');
        withCapsuleBase(repo, pinnedMain, t.target.head, host.git, () => {});
        comparison = pinnedMain;
        repair = t.target;
        if (params.recovery !== undefined && repairPolicy.recovery === 'partial-red') {
          const source = parseRepairRecovery(params.recovery);
          recovered = await recoverRepair(source, repair.head, args => host.git(repo, args), options.recoverySource);
          recoverySource = { host: source.host, branch: source.branch, head: recovered };
        } else if (!bundled && comparison && /^[a-f0-9]{40}$/.test(comparison)) {
          try { host.git(repo, ['cat-file', '-e', comparison]); }
          catch { host.git(repo, ['fetch', '-q', repairPolicy.remote, comparison]); }
        }
      }
      // the verify_how block (reproduce · failing test) is code-work evidence — a non-code work-graph body gets the goal alone
      const brief = workGraph ? (input.goal ?? '').replace(/\n*<!-- verify_how -->[\s\S]*?<!-- \/verify_how -->\s*$/u, '').trim()
        : typeof params.askRunId === 'string' && params.askRunId
          ? (hasSingleVerifyHowBlock(input.goal) ? input.goal! : `${input.goal}\n\n<!-- verify_how -->\n${resolveBriefPolicy(fleetPolicy, policyPath).brief!.verifyHow}\n<!-- /verify_how -->`)
          : buildWorkerBrief(input, resolveBriefPolicy(fleetPolicy, policyPath));
      const passport = renderPrPassport(params.prPassport && typeof params.prPassport === 'object' ? params.prPassport as Parameters<typeof renderPrPassport>[0] : undefined);
      const wholeGoal = (codeVerb ? `${brief}\n\nVerb: ${verbParam}\nContext: ${JSON.stringify(params.context ?? {})}\nPrior: ${JSON.stringify(params.prior ?? {})}\n${CODE_INSTRUCTION}${passport}` : bundled ? `Repair PR #${repairPr} at ${bundled}. Run focused tests and commit here. No GitHub access. Never run gh or push. HQ delivers the repair.\n\n${brief}${passport}`
        : repair && repairPolicy ? `${repairNote(repairPolicy, repair)}\n\n${brief}${passport}` : `${brief}${passport}`) + memberBrief;
      const phaseCutAfterMs = typeof params.phaseCutAfterMs === 'number' && Number.isFinite(params.phaseCutAfterMs)
        && params.phaseCutAfterMs > 0 ? params.phaseCutAfterMs : null;
      const nowMs = (options.now ?? (() => new Date()))().getTime();
      materializeElanWorkdir(body);
      const goalPath = join(body.body!.scratchDir, engineSettings.goalFile), handoffIn = typeof params.handoffIn === 'string' && params.handoffIn ? params.handoffIn : null;
      const workInput = (goal: string): string => (all => verbUnit ? verbUnitInput(all, verbUnit.inputs) : all)(
        workGraphInput(goal, { workdir: worktree, artifacts: body.body!.artifactsDir, goalFile: goalPath, handoffIn, handoffRef: parseHandoffReference(params.handoffRef), context: params.context, prior: params.prior }));
      const goalText = fitGoal(wholeGoal, typeof params.model === 'string' ? params.model : (params.brainEnv as { ELANOUS_LLM_MODEL?: string } | undefined)?.ELANOUS_LLM_MODEL ?? body.env.ELANOUS_LLM_MODEL, body.body!.scratchDir, ...(workGraph ? [workInput] : []));
      if (plain) mkdirSync(worktree, { recursive: true });
      // agent: {goal} stays a slot every turn fills (the continue loop adds --session from the second turn on) · graph: the goal is
      // a file in the body's scratch dir ({goal_file}) · `eln` = the contract's eln
      let template: string[];
      let env: Record<string, string>;
      if (engine === 'graph') {
        if (repairPolicy && !recovered) writeFileSync(join(body.body!.scratchDir, 'repair-gate.json'),
          JSON.stringify({ base: comparison, start: repair?.head, capMs: repairPolicy.focusedTestMs }));
        writeFileSync(goalPath, `${goalText}\n`);
        template = withContractEln(body, workGraph
          ? fillWorkGraphArgv(argv, isAbsolute(workGraph) ? workGraph : join(codeRoot, workGraph), workInput(goalText))
          : fillGraphRuntimeArgv(argv, goalPath));
        // the launch stamp: the child's run ledger names the fleet-batch door and this capsule (run-origin row)
        env = { ...body.env, ...(repair ? { ELANOUS_REPAIR_PR: String(repair.pr) } : {}),
          ...(workGraph ? { [CHILD_CHECKPOINT_ENV]: join(body.body!.scratchDir, 'graph-checkpoint.json') } : {}),
          ELANOUS_HARNESS_ENTRANCE: engineSettings.entrance, ELANOUS_LOOP_NAME: `fleet-capsule:${id}`,
          ...(hetero && handoffIn ? { [hetero.handoff.envIn]: handoffIn } : {}) };
      } else {
        template = withContractEln(body, fillRuntimeArgv(argv, { goal: '{goal}', model: typeof params.model === 'string' ? params.model : null }));
        // CHILD-HARNESS-ELN-MODEL-ARGV: the selected brain rides the child's env as ELANOUS_LLM_MODEL — the eln-model
        // runtime argv carries no root-only --provider/--model flags (12-04 gcp4: eln refuses a --provider before `agent`).
        // The workdir contract's sanitized env is the one door the brain goes through, so it is set here, never inherited.
        const parentPolicy = process.env[HARNESS_POLICY_ENV];
        const modelEnv: Record<string, string> = {};
        if (typeof params.model === 'string' && params.model) modelEnv.ELANOUS_LLM_MODEL = params.model;
        env = { ...body.env, ...modelEnv, [HARNESS_POLICY_ENV]: [...(parentPolicy ? [`${parentPolicy}\n`] : []), CHILD_HARNESS_END_INSTRUCTION, ...(doneArtifact === 'pr' && !ship ? [CHILD_HARNESS_PR_END_INSTRUCTION] : [])].join('\n') };
      }
      if (typeof params.endingReportId === 'string' && params.endingReportId.trim()) {
        env[RUN_REPORT_ID_ENV] = params.endingReportId;
        env[RUN_REPORT_ROOT_ENV] = body.stateRoot;
        env.ELANOUS_ENDING_REPORT_REPO = worktree;
      }
      // LAUNCH-ON-LIVE-SUPPLY (CAPSULE-CHILD-BRAIN-LEASE): the batch's brain receipt — the child rides the brain that answered the
      // one-tool ping (only the two brain names the workdir allowlist keeps · never a credential)
      const brainEnv = params.brainEnv && typeof params.brainEnv === 'object' ? params.brainEnv as Record<string, unknown> : null;
      if (brainEnv) rideBrain(env, brainEnv);
      requireLiveCapsuleBrain(env);
      logWorkLimits(`child-harness:${id}`, env, launchEnv);
      const lifecycle = (event: string, detail: Record<string, unknown> = {}) => {
        debug.log('child-harness', event, { capsuleId: id, host: hostname(),
          brain: env.ELANOUS_LLM_MODEL || null, runtime, engine,
          elapsedMs: Math.max(0, (options.now ?? (() => new Date()))().getTime() - nowMs), ...detail,
        }, { level: 'info', registeredSinks: true });
      };
      const registryId = `capsule:${id}`;
      env.ELANOUS_PARENT_WORKER_ID = registryId;
      if (typeof params.askRunId === 'string' && params.askRunId.trim()) {
        env.ELANOUS_PARENT_RUN_ID = params.askRunId;
        if (typeof params.seat === 'string' && params.seat.trim()) env.ELANOUS_HARNESS_SEAT = params.seat;
        if (!repair && engine === 'graph' && !workGraph && typeof params.base === 'string' && params.base) {
          const index = template.indexOf('--base');
          if (index < 0 || index + 1 >= template.length) throw new Error('ask fleet graph runtime has no --base argument');
          template[index + 1] = params.base;
        }
      }
      // the base is the caller's (a cell's head) · a repair's is the PR head · git's own default is the repo's HEAD
      // The base of a body that goes on is the name of its parked work (park/…), not a commit: a name is read here, and only a commit is
      // fetched. Read as a commit it was refused, and the body did not start (12-23 07:01, 07:14).
      if (repo && !repair) {
        if (dispatchedHead && /^[a-f0-9]{40}$/.test(baseRef)) withCapsuleBase(repo, baseRef, null, host.git, () => {});
        else ensureCapsuleCommit(repo, baseRef, host.git);
      }
      const read = () => {
        try { return host.git(repo!, ['rev-parse', '--verify', `${repair ? repair.head : baseRef}^{commit}`]).trim(); }
        catch (error) { throw repair ? error : new Error(`git worktree base unknown — this server has nothing named ${baseRef}`, { cause: error }); }
      };
      // not a constant: a body that goes on from parked work takes main in first, and the checks then count from that merge (below)
      let baseSha = repo ? read() : '';
      let mainNote = '';
      const parked = !repair && /^park\/[A-Za-z0-9._-]+\/[a-f0-9]{12}$/.test(baseRef);
      const main = repo && repair ? comparison! : null;
      const branch = typeof params.branch === 'string' ? params.branch : null;
      // A body that goes on from a commit: its folder starts there, and the checks still count from the base.
      const start = repo && !repair && typeof params.start === 'string' && params.start !== baseSha ? params.start : null;
      if (start && (parked || !/^[a-f0-9]{40}$/.test(start))) throw new Error('The commit to go on from must be a full commit on top of the base');
      if (branch && (repair || parked || !repo)) throw new Error('A unit branch requires a fresh CODE worktree');
      if (repo && branch) host.git(repo, ['check-ref-format', '--branch', branch]);
      if (repo) {
        const add = () => workspace.add(repo, ['worktree', 'add', ...(branch ? ['-b', branch] : parked ? [] : ['--detach']), '-q', worktree, parked ? baseRef : main ?? start ?? baseSha], main ?? baseSha);
        if (dispatchedHead || repair || start) withCapsuleBase(repo, main ?? baseSha, repair?.head ?? start, host.git, add);
        else add();
        if (start) host.git(repo!, ['merge-base', '--is-ancestor', baseSha, start]);
        // A-RESUMED-BODY-TAKES-MAIN-IN-FIRST (12-31: six goals in one hour went on from work parked ten hours before, about 650 commits
        // behind main; main was never brought in, and the rules check of the day was not in their folder). The main HQ sent is merged
        // into the parked work before the body starts (a merge, never a rebase). The checks then count from that merge, as they
        // counted from the parked commit before: only what this body adds. Where it does not merge by itself, nothing is left half
        // done: the merge is taken back and the body is told to do it as its first step. Never a reason not to start.
        if (parked && dispatchedHead && /^[a-f0-9]{40}$/.test(dispatchedHead)) {
          const as = ['-c', 'user.name=elanous-capsule', '-c', 'user.email=capsule@elanous.invalid'];
          try {
            withCapsuleBase(repo, dispatchedHead, null, host.git, () => {});
            const behind = host.git(worktree, ['rev-list', '--count', `HEAD..${dispatchedHead}`]).trim();
            if (behind !== '0') {
              try {
                // With a limit: a merge can hang (12-31: one ran 57 minutes on a server whose store lacked an object).
                // No download from inside the merge: an object the store lacks ends it at once instead of starting a fetch.
                host.git(worktree, [...as, 'merge', '-q', '--no-edit', dispatchedHead], CAPSULE_MERGE_LIMIT_MS, { GIT_NO_LAZY_FETCH: '1' });
                baseSha = host.git(worktree, ['rev-parse', 'HEAD']).trim();
                emit({ kind: 'output', stream: 'stdout', text: `child harness resumed work took main in: ${behind} commits, the checks count from ${baseSha.slice(0, 12)}\n` });
              } catch (failed) {
                let meet = '';
                try { meet = host.git(worktree, ['diff', '--name-only', '--diff-filter=U'], CAPSULE_MERGE_LIMIT_MS).trim().split('\n').filter(Boolean).slice(0, 12).join(', '); } catch { /* the files are not named */ }
                try { host.git(worktree, ['merge', '--abort'], CAPSULE_MERGE_LIMIT_MS); } catch { /* nothing was started */ }
                if (meet) {
                  // The two meet in a file: the body can do this merge, and is told to do it first.
                  mainNote = `\nMain has moved ${behind} commits since this work was parked, and it does not merge in by itself (they meet in: ${meet}). Your first step, before anything else and whatever is said above about other commits: \`git merge ${dispatchedHead}\`, resolve what meets by meaning so that both sides' work stays, and commit. Then go on with the goal.`;
                  emit({ kind: 'output', stream: 'stdout', text: `child harness resumed work could not take main in by itself (${behind} commits, they meet in ${meet}): the body is told to merge first\n` });
                } else {
                  // No file meets: the merge did not end in its time, or git itself failed. The body would hang the same way, so it is
                  // not told to merge: it goes on from the parked commit, as before this rule.
                  // An object the store lacks is its own case: the merge ended at once (it may not download), it was not slow.
                  const lacks = /missing (?:blob|tree|commit|object)|unable to read (?:sha1 file|tree|[0-9a-f]{7,40})|could not (?:fetch|read) [0-9a-f]{7,40}|lazy fetching disabled|promisor/iu.test(String(failed));
                  const how = lacks ? `an object of main is missing in this server's store (a merge may not start a download), so main (${behind} commits) was not merged in`
                    : `the merge of main (${behind} commits) did not end within ${Math.round(CAPSULE_MERGE_LIMIT_MS / 60_000)} minutes or failed`;
                  emit({ kind: 'output', stream: 'stderr', text: `child harness resumed work: ${how}, the body goes on from the parked commit: ${String(failed).slice(0, 200)}\n` });
                }
              }
            }
          } catch (error) {
            emit({ kind: 'output', stream: 'stderr', text: `child harness resumed work: main could not be fetched or read, the body goes on from the parked commit: ${String(error).slice(0, 200)}\n` });
          }
          // a graph reads its goal from the file written above
          if (mainNote && engine === 'graph') try { writeFileSync(goalPath, `${readFileSync(goalPath, 'utf8').trimEnd()}\n${mainNote}\n`); } catch { /* the argv's goal still carries it for an agent */ }
        }
        // FLEET-CANARY-HEAD-MISMATCH: work HQ harvests (--no-open-pr) stays on the exact base HQ sent. The nested harness makes its own
        // worktree, so the default-branch sentinel would move it to whatever landed since (canary S9 pr/head-mismatch on every landing).
        const pinned = params.base === baseSha && template.includes('--no-open-pr');
        if (!repair && (dispatchedHead || pinned)) {
          const index = template.indexOf('--base');
          if (index >= 0) template[index + 1] = baseSha;
        }
      }
      // GC bookkeeping never fails the capsule itself.
      if (repo && existsSync(worktree)) {
        try { (await import('./capsule-workspace-store.js')).registerWorkspace(worktree, repo, 'fleet-batch', baseSha, body.stateRoot); }
        catch (error) { debug.log('fleet-child', 'workspace-register-failed', { worktree, error: String(error) }); }
      }
      let pushDir: string | undefined;
      // Read before the body starts: afterwards the remote's address is the body's to change.
      let mainUrl: string | undefined;
      const salvagePolicy = options.salvagePushPolicy !== undefined ? options.salvagePushPolicy : loadSalvagePushPolicy(policyPath);
      const pushRemote = salvagePolicy?.remote ?? 'origin';
      let remoteBefore: Map<string, string> | null = null;
      if (repo && !ship) {
        try {
          remoteBefore = new Map(host.git(worktree, ['ls-remote', '--heads', pushRemote]).trim().split('\n').filter(Boolean).map(line => {
            const [sha, ref] = line.split(/\s+/); return [ref!, sha!];
          }));
        } catch { /* existing check remains available when the remote cannot be observed */ }
      }
      if (repo) {
        try {
          if (options.runBody) try { mainUrl = remoteFrom(repo, host.git(repo, ['remote', 'get-url', 'origin']).trim()); } catch { /* no remote: every change since the start counts */ }
          const receipt = workspace.receipts.get(worktree)!;
          writeFileSync(join(body.body!.scratchDir, 'workspace-receipt.json'), JSON.stringify(member ? { ...receipt, member } : receipt));
          if (repair) {
            const mergeArgs = ['-c', 'user.name=elanous-capsule', '-c', 'user.email=capsule@elanous.invalid', 'merge', '-q', '--no-edit', recovered ?? repair.head];
            try {
              host.git(worktree, mergeArgs, CAPSULE_MERGE_LIMIT_MS);
            } catch (mergeError) {
              if (String(mergeError).includes('ETIMEDOUT')) throw new Error(`mission workspace preparation failed: the merge of ${recovered ?? repair.head} did not end in time on this server: not measured`);
              throw formatGitExecError(mergeError, ['merge', '-q', '--no-edit', recovered ?? repair.head]);
            }
            const merged = host.git(worktree, ['rev-parse', 'HEAD']).trim();
            template = fillRepairRuntimeArgv(template, { ...repair, branch: bundled && merged === repair.head ? repair.branch : merged });
          }
          pushDir = installCapsulePush(worktree, join(body.salvageRoot!, id));
          if (pushDir && options.runBody) guardSubagentResult(pushDir, comparison ?? baseSha, options.security4PolicyPath, mainUrl);
          if (pushDir && options.runBody) typesElsewhere(pushDir);
          if (pushDir && codeVerb) writeFileSync(join(pushDir, 'code-deliverable'), baseSha);
          if (pushDir && repair) {
            writeFileSync(join(pushDir, 'repair-head'), repair.head);
            writeFileSync(join(pushDir, 'repair-base'), comparison!);
            if (options.runBody) keepPrTests(pushDir);
          }
        } catch (error) {
          try { host.git(repo, ['worktree', 'remove', '--force', worktree]); }
          catch (cleanupError) { debug.log('fleet-child', 'workspace-cleanup-failed', { worktree, error: String(cleanupError) }, { level: 'warn' }); }
          throw error;
        }
      }
      /** CELL-SPLITTER-THROUGH-DOOR: the proof shards the cell door scaffolded — the child's «done» PR head must carry every one */
      let splitShards: readonly string[] = [];
      if (params.splitChild) {
        try {
          if (!repo) throw new Error('split child requires a checkout');
          const { parseGoalContract } = await import('../kit/goal-contract/index.js');
          const { loadCellDoorPolicy, scaffoldSplitProofs } = await import('../kit/cell-door/index.js');
          const child = params.splitChild as { contract?: unknown; files?: unknown };
          const parsed = parseGoalContract(child.contract);
          if (!('value' in parsed) || !Array.isArray(child.files) || child.files.some(file => typeof file !== 'string')) throw new Error('invalid split child proof contract or file list');
          splitShards = scaffoldSplitProofs(parsed.value, worktree, loadCellDoorPolicy(), child.files);
          // A graph starts a separate worktree from --base, which cannot see uncommitted scaffolds.
          // Seed only these files, keeping baseSha as the original delivery baseline.
          if (engine === 'graph' && !workGraph && !options.runBody && splitShards.length) {
            const index = template.indexOf('--base');
            if (index < 0 || index + 1 >= template.length) throw new Error('split child graph runtime has no --base argument');
            if (host.git(worktree, ['status', '--porcelain', '--', ...splitShards]).trim()) {
              host.git(worktree, ['add', '--', ...splitShards]);
              host.git(worktree, ['-c', 'user.name=elanous-capsule', '-c', 'user.email=capsule@elanous.invalid', 'commit', '-qm', 'Prepare split child proof']);
            }
            template[index + 1] = host.git(worktree, ['rev-parse', 'HEAD']).trim();
          }
        } catch (error) {
          if (repo) try { host.git(repo, ['worktree', 'remove', '--force', worktree]); } catch { /* preserve the original refusal */ }
          throw error;
        }
      }
      // SPOT-WORK-CHECKPOINT-TO-HQ: a ship-mode capsule names its in-flight work as a local ref every capsule.every_min and at once on
      // the interruption notice — HQ pulls it (no push · no credential here). Off when the policy is missing (named on one line).
      // Every other code capsule does the same: a union member or a pushing capsule loses its folder with the host just as well.
      let checkpointer: { stop(done?: boolean, quiet?: boolean): void; nameLeft(): Promise<void> } | null = null;
      if (repo && !plain) {
        let ck: SpotCheckpointPolicy | null = null;
        try { ck = options.spotCheckpointPolicy !== undefined ? options.spotCheckpointPolicy : loadSpotCheckpointPolicy(spotCheckpointPolicyPath(codeRoot)); }
        catch (error) { emit({ kind: 'output', stream: 'stdout', text: `child harness checkpoint off: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}\n` }); }
        if (ck) {
          const policyCk = ck;
          const goalIdCk = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
          const snap = liveCapsuleSnapshot({ goalId: goalIdCk, baseSha, refPrefix: policyCk.capsule.refPrefix, neverCopy: policyCk.capsule.neverCopy,
            note: () => handoverNote(goalIdCk, keptFacts(body.body!.artifactsDir) ?? {}),
            checkout: () => salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, 'origin', (cwd, args) => host.git(cwd, args)) });
          const loop = startCapsuleCheckpointer({ policy: policyCk.capsule, snapshot: (reason, force) => {
            const saved = snap.snapshot(reason, force);
            lifecycle('checkpoint', { reason, ...saved });
            return saved;
          },
            // A failed copy still stops the body; the final copy after stopping retries it.
            onNotice: () => void this.stop(id, 'infra_interrupted').catch(error => emit({ kind: 'output', stream: 'stderr', text: String(error) })),
            poll: options.interruptionPoll ?? (async () => {
              const asked = readAskStop(goalIdCk);   // its asker ends this one body; the server stays
              if (asked) return asked;
              const n = await pollInterruption(policyCk.capsule.interruption); if (n) hearHere(n); return n;
            }),
            emit: (line) => emit({ kind: 'output', stream: 'stdout', text: `child harness ${line}\n` }) });
          checkpointer = { stop: (done, quiet) => {
            loop.stop();
            // The interval save can be minutes old: an unfinished capsule saves its last files before the next body takes over.
            // SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW: after a notice that copy says the body stopped, so HQ starts the goal elsewhere at once. Only when
            // nothing it started is left; otherwise the goal waits until the cloud says that the server is off.
            const notice = loop.noticed();
            const reason = notice && quiet ? `${STOPPED} action=${notice.action} time=${notice.time}`
              : notice ? QUIESCENCE_UNCONFIRMED : 'ended unfinished';
            // REFUSED-REPAIR-IS-KEPT: a finished repair can still be refused at the hand-over that comes now, and then its last minute would be in no copy.
            const handsOver = !!done && !!ship && !!repair;
            if (!done || handsOver) try { emit({ kind: 'output', stream: 'stdout', text: `child harness ${snap.snapshot(handsOver ? 'handed over' : reason, !!notice).line}\n` }); }
              catch (error) { emit({ kind: 'output', stream: 'stdout', text: `child harness checkpoint failed: ${String(error).slice(0, 200)}\n` }); }
            snap.dispose();
            // The result is on its branch or PR; only an unfinished capsule leaves a checkpoint to resume from.
            if (done && !ship) try { for (const end of ['', NOTE_SUFFIX]) host.git(repo, ['update-ref', '-d', `${policyCk.capsule.refPrefix}${goalIdCk}${end}`]); }
              catch (error) { debug.log('fleet-child', 'checkpoint-drop-failed', { goal: goalIdCk, error: String(error) }); }
          },
            // WHAT-A-BODY-LEAVES-GETS-A-NAME: HQ takes in only names, and the goal's one is not all that bodies leave.
            nameLeft: async () => {
              const left = await nameLeftWork({ repo, policy: policyCk.capsule, live: [...capsules.values()].filter(c => c.id !== id && !c.end).map(c => c.worktree) });
              if (left.line) emit({ kind: 'output', stream: 'stdout', text: `child harness ${left.line}\n` });
            } };
        }
      }

      let firstStart!: { resolve: () => void; reject: (error: Error) => void };
      const started = new Promise<void>((resolve, reject) => { firstStart = { resolve, reject }; });
      let turnNo = 0;
      const capsule = {
        id, ...(member ? { member } : {}), repo, worktree, plain, salvageDir: plain ? join(dirname(worktree), 'salvage') : join(body.salvageRoot!, id), baseSha,
        workdir: { ...body, base: { ref: repair ? bundled ? repair.branch : `${repairPolicy!.remote}/${repair.branch}` : baseRef, sha: baseSha || null } },
        current: null, out: '', engine, stopReason: null, treeStop: null, bodyAbort: new AbortController(),
        phaseClock: engine === 'graph' && !workGraph && phaseCutAfterMs !== null ? { graphId, launchedAt: nowMs, measureAfterMs: phaseCutAfterMs } : null, end: null, outputPr: null, timeoutSalvageFailure: null, handoff: null, peakRssBytes: null,
      } as Omit<Capsule, 'ended'> as Capsule;
      let lastError = '';   // the last line of the running turn's error output, whole: a child that dies early says why only there
      const runTurn = async (turnArgv: readonly string[], cwd = worktree): Promise<{ out: string; exitCode: number | null; exitSignal: NodeJS.Signals | null; pid?: number }> => {
        turnNo += 1;
        let child: ChildProcess;
        try {
          child = host.start(turnArgv, cwd, env);
        } catch (error) {
          const e = new Error(`child harness turn ${turnNo} did not start: ${error instanceof Error ? error.message : String(error)}`);
          if (turnNo === 1) firstStart.reject(e);
          throw e;
        }
        capsule.current = child;
        capsule.pid = child.pid;
        // Each continuation and repair replaces the process under the same worker id.
        child.once('spawn', () => {
          lifecycle('spawn', { turn: turnNo, pid: child.pid ?? null });
          if (child.pid) onPid?.(child.pid);
          if (turnNo === 1) {
            const receipt = workspace.receipts.get(worktree);
            if (receipt) {
              const measured = { ...receipt, spawnMs: performance.now() - workspaceSpawnStarted };
              try { writeFileSync(join(body.body!.scratchDir, 'workspace-receipt.json'), JSON.stringify(measured)); }
              catch { emit({ kind: 'output', stream: 'stderr', text: 'Could not persist workspace spawn receipt\n' }); }
              emit({ kind: 'output', stream: 'stdout', text: `child workspace spawned ${JSON.stringify(measured)}\n` });
            }
            firstStart.resolve();
          }
        });
        let out = '';
        child.stdout?.on('data', (d: Buffer) => { out += d.toString(); capsule.out += d.toString(); });
        lastError = '';
        child.stderr?.on('data', (d: Buffer) => { lastError += d.toString(); lastError = lastError.slice(lastError.trimEnd().lastIndexOf('\n') + 1); emit({ kind: 'output', stream: 'stderr', text: d.toString() }); });
        const exit = await new Promise<{ exitCode: number | null; exitSignal: NodeJS.Signals | null }>((resolveExit) => {
          child.once('error', (error) => {
            if (turnNo === 1) firstStart.reject(error);
            resolveExit({ exitCode: null, exitSignal: null });
          });
          child.once('close', (code, signal) => {
            // Some host adapters only report completion.
            if (turnNo === 1) firstStart.resolve();
            resolveExit({ exitCode: code, exitSignal: signal ?? null });
          });
        });
        capsule.current = null;
        return { out, exitCode: exit.exitCode, exitSignal: exit.exitSignal, pid: child.pid };
      };
      const runGraphPass = async (): Promise<ChildHarnessContinueResult> => {
        if (recovered) {
          firstStart.resolve();
          return { state: 'blocked', turns: 0, sessionId: null, reply: '', reason: `recovered partial repair ${recovered} tests=red` };
        }
        emit({ kind: 'output', stream: 'stdout', text: `child harness graph run started (${runGraphFile})\n` });
        const startedMs = Date.now();
        let ran = await runTurn(template);
        // Resume only a crashed standalone graph child, never a supervisor stop or an SI closure pipeline.
        if (workGraph) {
          const cap = checkpointPolicy().maxResumes;
          for (let attempt = 0; ran.exitSignal && !capsule.stopReason && attempt < cap; attempt++) {
            if (!existsSync(env[CHILD_CHECKPOINT_ENV]!)) break;
            emit({ kind: 'output', stream: 'stdout', text: 'child harness resuming durable graph checkpoint\n' });
            ran = await runTurn(template);
          }
        }
        // the capsule follows its run's LATEST walk (a supervisor re-walk is si-<run>-2 …) and, when the process printed no end
        // (stopped · timed out · crashed), takes the run id and the PR from the ledgers (fleet 12-04 04:4x: 7/8 «run none»)
        let end = workGraph ? parseWorkGraphRunEnd(ran.out) : parseGraphRunEnd(ran.out);
        const outputNumber = end.prNumber ?? (end.prUrl ? Number(prRefInReply(end.prUrl)) || null : null);
        try {
          const facts = end.runId ? null : findCapsuleRun(body.stateRoot, id, startedMs - 60_000);
          const runId = end.runId ?? facts?.runId ?? null;
          end = withLedgerFacts(end, facts, runId ? latestGraphWalk(body.stateRoot, graphId, runId) : null);
          if (!end.graphRunId && !workGraph) {
            const walk = findGraphWalkByPid(body.stateRoot, graphId, ran.pid, startedMs - 60_000);
            if (walk) end = { ...end, graphRunId: walk };
          }
        } catch { /* observation never changes the end */ }
        // the node-kind distribution of THIS run, read from its runGraph ledger in the contract's state root (fail-soft: omitted)
        let kinds: string | null = null;
        try {
          const path = end.graphRunId ? readGraphRunPath(body.stateRoot, graphId, end.graphRunId) : null;
          if (path) {
            path.forEach((node, index) => lifecycle('node', { node, index, graphRunId: end.graphRunId, observedAt: 'graph-end' }));
            kinds = nodeKindLine(nodeKindDistribution(path, nodeKinds!));
          }
          const last = path?.at(-1);
          if (end.stage === null && last && terminals![last]) end = { ...end, stage: last };
          if ((end.stage === 'error' || end.stage === 'aborted' || end.stage === 'timed-out') && end.graphRunId) {
            const failure = readGraphRunFailure(body.stateRoot, graphId, end.graphRunId, nodeKinds!);
            if (failure && !/implement-abort=no-diff\b/u.test(end.detail ?? '')) end = { ...end, detail: failure };
          }
        } catch { /* observation never changes the end */ }
        // Only the answer of a body that changed nothing has a limit. The next body reads all of any other end.
        if (!workGraph && end.detail && /implement-abort=/u.test(end.detail)) end = { ...end,
          detail: end.detail.match(/implement-abort=([a-z-]+)/u)?.[1] === 'no-diff' ? boundedImplementDetail(end.detail) : redactSecretText(end.detail) };
        if (end.stage === null && end.runId) {
          try {
            const ledgerDir = runLedgerDir(body.stateRoot);
            const existing = loadRunLedger(end.runId, ledgerDir);
            if (!existing?.some((entry) => entry.event === RUN_STOP_EVENT)) {
              const costRssMb = policy.cost?.rssMb ?? null;
              const rssExceeded = capsule.peakRssBytes !== null && costRssMb !== null && capsule.peakRssBytes > costRssMb * 1024 * 1024;
              const terminationCause = classifyPodDiedCause({
                signal: ran.exitSignal,
                rc: ran.exitCode,
                oomKilled: rssExceeded || (ran.exitSignal === 'SIGKILL' && rssExceeded),
                deadlineExceeded: isGoalTimeoutStop(capsule.stopReason),
                detail: capsule.stopReason ?? (ran.exitSignal ? `signal ${ran.exitSignal}` : ran.exitCode !== null ? `rc ${ran.exitCode}` : undefined),
              });
              const handling = handlePodDiedByCause(terminationCause);
              recordPodDiedStop({
                runId: end.runId,
                site: 'fleet-child-harness',
                class: handling.class,
                cause: `capsule child terminated (${terminationCause.kind}${terminationCause.signal ? `:${terminationCause.signal}` : terminationCause.limit ? `:${terminationCause.limit}` : terminationCause.rc !== undefined ? `:${terminationCause.rc}` : ''})`,
                evidenceRef: `run-ledger:${end.runId}:stop`,
                nextMove: handling.nextMove,
                terminationCause,
              }, (entry) => appendRunLedgerEntry(entry, ledgerDir));
            }
          } catch { /* ledger persistence never changes capsule outcome */ }
        }
        const worktreeDelivery = !workGraph ? worktreeDeliveryReason(template, { repair: !!repair, ship: !!ship, selfChecked: selfCheckDeferredPr }) : null;
        let rawJudged = judgeGraphRunEnd({ ...end, worktreeDelivery }, ran.exitCode, terminals!, capsule.stopReason, kinds);
        // A standalone verb's own process must succeed; unlike SI, it has no supervisor re-walk to recover a failed exit.
        if (verbUnit && rawJudged.state === 'done' && ran.exitCode !== 0) {
          rawJudged = { ...rawJudged, state: 'blocked', reason: `terminal ${end.stage} but child exit ${ran.exitCode ?? ran.exitSignal ?? 'unknown'}` };
        }
        if (workGraph && existsSync(env[CHILD_CHECKPOINT_ENV]!)) {
          const { resumeCount, lostMinutes } = readChildCheckpoint(env[CHILD_CHECKPOINT_ENV]!);
          rawJudged = { ...rawJudged, resumeCount, lostMinutes,
            reason: `${rawJudged.reason} · resumes ${resumeCount} · lost-minutes <= ${lostMinutes.toFixed(3)}` };
        }
        // CHILD-HARNESS-VERB-UNITS: a done verb unit files its ledger answer as the body's envelope · no answer = blocked, even when
        // another envelope sits in the artifacts dir (the verb's own result is the deliverable)
        let memberReport: string | undefined;
        if (verbUnit && rawJudged.state === 'done') {
          const filed = end.graphRunId ? writeVerbUnitReceipt({ bodyId: id, artifactsDir: body.body!.artifactsDir, stateRoot: body.stateRoot, graphId, graphRunId: end.graphRunId, verb: verbUnit.verb }) : null;
          const line = `verb ${verbUnit.verb} ${filed ? `result ${filed}` : 'left no result in its run ledger'}`;
          emit({ kind: 'output', stream: 'stdout', text: `child harness ${line}\n` });
          if (!filed) rawJudged = { ...rawJudged, state: 'blocked', reason: `${rawJudged.reason} · ${line}` };
          if (filed && capsule.member && verbUnit.verb !== 'make') {
            try {
              const receipt = readFileSync(join(body.body!.artifactsDir, filed), 'utf8');
              const answer: unknown = JSON.parse(receipt).result;
              if (answer !== null && answer !== undefined && (typeof answer !== 'string' || (answer.trim() && !/^(unknown|undefined|null)$/i.test(answer.trim()))) && (typeof answer !== 'object' || Object.keys(answer).length > 0)) memberReport = receipt;
            } catch { /* no readable report is not a successful receipt */ }
          }
        }
        const said = end.stage === null && capsule.stopReason === null ? redactSecretText(lastError).trim() : '';
        const bare = end.stage === null && ran.exitCode === null && ran.exitSignal && capsule.stopReason === null
          ? { ...rawJudged, reason: `graph run printed no terminal (exit ${ran.exitSignal})` }
          : rawJudged;
        const judged = said ? { ...bare, reason: `${bare.reason} · last error line: ${said}` } : bare;
        const prRef = end.prNumber !== null ? String(end.prNumber) : (end.prUrl ? prRefInReply(end.prUrl) : null);
        // a work graph's «done» is the runtime's artifact (envelope) · si-pipeline's is per terminal (pr)
        const artifact = codeVerb ? null : workGraph ? doneArtifact : end.stage ? engineSettings.doneArtifact.graph[end.stage] ?? null : null;
        let verified = false;
        const result = requireDoneArtifact(judged, artifact, prRef, (ref) => {
          const seen = checkPr(ref);
          verified = seen === true && ref === String(outputNumber);
          return seen;
        }, () => {
          try { handbackArtifacts([worktree], body.body!.artifactsDir, baseSha, host.git); } catch { /* the envelope read below decides */ }
          return readArtifactEnvelopes(body.body!.artifactsDir).envelopes.map((e) => e.id);
        });
        const withGraphRun = end.graphRunId ? { ...result, graphRunId: end.graphRunId } : result;
        // The line about the end holds the start of the detail; the next body is told all of it.
        if (withGraphRun.state === 'blocked' && end.detail && !withGraphRun.reply.includes(end.detail)) capsule.lastReply = `${withGraphRun.reply}\n${end.detail}`;
        if (!workGraph && withGraphRun.state === 'blocked') {
          const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
          return withImplementAbort(withGraphRun, end.detail, goalId);
        }
        if (workGraph) {
          if (capsule.member && verbUnit && verbUnit.verb !== 'make' && withGraphRun.state === 'done') {
            capsule.reportReply = true;
            return { ...withGraphRun, reply: memberReport ?? '' };
          }
          return { ...withGraphRun, reply: `work-graph ${workGraph} · ${withGraphRun.reply}` };
        }
        if (withGraphRun.state === 'done' && artifact === 'pr' && verified && repo) capsule.outputPr = `${repo}#${outputNumber}`;
        const stageTimings = end.graphRunId ? readCapsuleStageTimings(body.stateRoot, graphId, end.graphRunId) : [];
        for (const stage of stageTimings) {
          const line = `stage ${stage.node} start=${stage.startedAt} end=${stage.endedAt ?? 'open'} minutes=${stage.minutes === null ? 'unmeasured' : stage.minutes.toFixed(2)}\n`;
          capsule.out += line;
          emit({ kind: 'output', stream: 'stdout', text: line });
        }
        return { ...withGraphRun, ...(stageTimings.length ? { stageTimings } : {}) };
      };
      // «done» is judged by its artifact BEFORE cleanup (cleanup awaits this promise · a blocked end keeps the worktree)
      const checkPr = (ref: string): boolean | null => (!ship && host.prExists ? host.prExists(ref, worktree) : null);
      const rulesPolicy = options.rulesGatePolicy !== undefined ? options.rulesGatePolicy : loadRulesGatePolicy(policyPath);
      const bodyCheck = options.bodyCheckPolicy !== undefined ? options.bodyCheckPolicy : loadBodyCheckPolicy(join(dirname(policyPath), 'capsule-rules-gate.yaml'));
      /** The salvage PR's checkout and branch (the rules gate runs there). */
      let cuts = '', tableOf = () => '';   // what the check node cut, for the reviewer of the pull request
      let salvaged: { readonly checkout: string; readonly branch: string } | null = null;
      let salvagedPreGated = false;
      const afterPregate = options.afterDone === undefined ? capsulePregateAfterDone : options.afterDone;
      const workSince = Date.now();
      const wrapped = options.bodyWrap ?? bodyWrapLive(typeof params.goalId === 'string' ? params.goalId.trim() : '', launchEnv);
      /** The graph checks and delivers this body's work, so it neither pushes nor opens its pull request. */
      const selfChecked = wrapped && !codeVerb && !repair && doneArtifact === 'pr' && !!repo && !!pushDir;
      let selfCheckDeferredPr = false;
      const checkEnv = options.checkRun ?? liveCheckRun(env);
      const askBrain = async (prompt: string, ms: number, other: boolean): Promise<string | null> => {
        if (options.askBrain) return options.askBrain(prompt, ms, other);
        const eln = policy.runtimes.eln, model = other ? otherCompany(env) : env.ELANOUS_LLM_MODEL;
        if (!eln || other && !model) return null;
        const child = host.start(withContractEln(body, childHarnessArgv(eln, prompt, null)), body.body!.scratchDir, { ...env, ...(model ? { ELANOUS_LLM_MODEL: model } : {}) });
        let out = '';
        child.stdout?.on('data', (d: Buffer) => { out = (out + d.toString()).slice(-200_000); });
        capsule.current = child;   // a stop of the goal ends this question too
        const code = await new Promise<number | null>(done => {
          const stop = () => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } done(null); };
          // stop the child when its time budget runs out (at least 1 ms)
          const timer = setTimeout(stop, Math.max(1, ms));
          child.once('error', () => { clearTimeout(timer); done(null); });
          child.once('close', c => { clearTimeout(timer); done(c); });
        });
        capsule.current = null;
        return code === 0 ? parseChildHarnessTurn(out, code).reply : null;
      };
      // Read advisory notes from the actual checkout; a missing policy or unreadable note leaves startup unchanged.
      let handover: ReturnType<typeof prepareHandover> = { reason: 'not available' };
      if (selfChecked) try {
        const checkpoint = options.spotCheckpointPolicy !== undefined ? options.spotCheckpointPolicy : loadSpotCheckpointPolicy(spotCheckpointPolicyPath(codeRoot));
        handover = checkpoint ? prepareHandover(args => host.git(worktree, args), typeof params.goalId === 'string' ? params.goalId.trim() : '', checkpoint.hq.resumeRefPrefix) : { reason: 'policy unavailable' };
      } catch { handover = { reason: 'policy unreadable' }; }
      // WRAP-AUTHOR: before the body starts. Whatever goes wrong here, the work starts with the goal's own words.
      const inBase = (path: string): string | null => { try { return host.git(worktree, ['show', `HEAD:${path}`]); } catch { return null; } };
      const sceneGreen = async (scene: string, ms: number): Promise<boolean | null> => { const r = await checkEnv(worktree, sceneOnce(scene), ms, capsule.bodyAbort.signal); return r.code === 0 ? true : r.code === 1 ? false : null; };
      let aside = false;   // the walk chose an end without a delivery: what the folder holds stays as the copy the next body starts from
      let authored: Authored = { state: 'kept', lines: [], notes: [], calls: 0, ms: 0 };
      if (selfChecked) {
        // Asked inside the chain: a policy file that cannot be read stops the walk later, and never the body.
        authored = await Promise.resolve().then(() => (options.wrapPolicy ?? loadWrapPolicy)()).then(p => authorGoal({ goal: goalText, exists: path => inBase(path) !== null, wallMs: p.authorMs, bigFiles: p.authorBigFiles, ask: (prompt, ms) => askBrain(prompt, ms, false),
          green: sceneGreen,
        })).catch((error: unknown) => ({ ...authored, state: 'weak' as const, notes: [`The conditions could not be read: ${String(error).slice(0, 200)}`] }));
        debug.log('fleet-child', 'goal-author', { id, goal: params.goalId, state: authored.state, lines: authored.lines.length, calls: authored.calls, ms: authored.ms });
      }
      // Pinned to the asked commit; a copy that cannot be made (no such commit, no room) refuses the body before it starts.
      const copy = reads ? await (options.acquireSnapshot ?? (async (r: string, at: string, state: string) => (await import('./capsule-snapshot-live.js')).acquireLiveSnapshot(r, at, 'child-harness', state)))(run.repo ?? process.cwd(), baseRef, body.stateRoot)
        .catch((error: unknown) => { throw new Error(`no read-only copy of the repository at ${baseRef}: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`); }) : null;
      if (copy) env[READS_ENV] = copy.root;
      const memberGoal = (copy ? `${goalText}\nThe repository stands in a read-only copy. Read, ListDir, Glob and Grep look into it, with paths from its top; there is no shell and nothing can be written. Your last reply holds the whole answer.` : selfChecked ? `${goalText}\n${authorWords(authored)}\n${selfCheckInstruction(body.body!.artifactsDir)}` : codeVerb ? `${goalText}\nBase commit: ${baseSha}. Your folder ${start ? `starts at ${start}, the work an earlier body left on top of it` : 'already starts there'}. Do not merge, rebase or reset onto another commit, even when the default branch has moved: the delivery is checked from this base.` : goalText) + mainNote;
      if (selfChecked && engine === 'graph') { // a graph reads its goal from this file and its input, both written before the check was known
        writeFileSync(join(body.body!.scratchDir, engineSettings.goalFile), `${memberGoal}\n`);
        const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
        template = template.map(a => a.replace(inJson(goalText), () => inJson(memberGoal)));
        // The walk checks the change and then opens the pull request. A graph that opened it itself would send unchecked work, and its base is a commit.
        if (!workGraph) {
          selfCheckDeferredPr = template.includes('--open-pr');
          template = template.map(a => a === '--open-pr' ? '--no-open-pr' : a);
        }
      }
      // A graph commits in a nested checkout. Pin the same hook even for a checkout created by an external runtime.
      const deliveryGit = (cwd: string, args: readonly string[], env?: Readonly<Record<string, string>>) => host.git(cwd,
        pushDir && args[0] === 'push' ? ['-c', 'core.hooksPath=' + pushDir, ...args] : args, undefined, env);
      /** The fleet pushes a member's commit: the push check waits for a free slot, longer than a body's command may run. */
      const pushSlice = (): void => checkSlice === keepCodeDeliverable ? undefined : pushCodeDeliverable(body.body!.artifactsDir, baseSha, args => {
        // The pre-push check reads the checkout it is run from, and a body may have committed in one it made below its own folder.
        const head = args[0] === 'push' ? args[2]?.split(':')[0] : undefined;
        const at = head ? [worktree, ...capsuleCheckouts(worktree, (c, a) => host.git(c, a))].find(c => { try { return host.git(c, ['rev-parse', 'HEAD']).trim() === head; } catch { return false; } }) : undefined;
        // the fleet pushes here, not the body: a red of the rules files goes on, named (the body hears of it right after, in its turn)
        try { return deliveryGit(at ?? worktree, args, args[0] === 'push' ? { ELANOUS_PUSH_BY_FLEET: '1' } : undefined); }
        catch (error) {
          const refused = args[0] === 'push' ? pushFeedback(pushDir)?.message : undefined;
          throw refused ? new Error(`the push of your commit was refused: ${refused}`) : error;
        }
      });
      /** The body changed nothing and names the code that is there already. That is an answer, not a broken delivery. */
      const nothingToChange = (reply: string): string | null => {
        try {
          if (host.git(worktree, ['status', '--porcelain']).trim() || ownCommits(args => host.git(worktree, args), baseSha) !== '0') return null;
          return alreadyThere(reply, path => { try { return host.git(worktree, ['show', `HEAD:${path}`]); } catch { return null; } });
        } catch { return null; }
      };
      /** Run a scene command asynchronously so other capsules and stop/abort stay responsive. */
      const runScene = (argv: readonly string[]): Promise<{ status: number | null; output: string }> => {
        if (capsule.stopReason !== null || capsule.bodyAbort.signal.aborted) {
          return Promise.resolve({ status: null, output: `stopped: ${capsule.stopReason ?? 'aborted'}` });
        }
        return new Promise((resolve) => {
          let child: ChildProcess;
          try { child = startChildHarnessProcess(argv, worktree, env); }
          catch (error) { resolve({ status: null, output: error instanceof Error ? error.message : String(error) }); return; }
          capsule.current = child;
          capsule.pid = child.pid;
          let output = '';
          let settled = false;
          const finish = (status: number | null, extra = '') => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            capsule.bodyAbort.signal.removeEventListener('abort', onAbort);
            if (capsule.current === child) capsule.current = null;
            resolve({ status, output: extra ? `${output}\n${extra}` : output });
          };
          const onAbort = () => { void stopChildHarnessProcess(child, options.stopGraceMs).catch(() => {}); };
          // Bound the scene process lifetime so a hung scene cannot stall the fleet worker.
          const timer = setTimeout(() => {
            void stopChildHarnessProcess(child, options.stopGraceMs).catch(() => {});
            finish(null, 'scene timed out');
          }, atLeast(600, 'command_default_sec') * 1000);
          capsule.bodyAbort.signal.addEventListener('abort', onAbort, { once: true });
          child.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
          child.stderr?.on('data', (d: Buffer) => { output += d.toString(); });
          child.once('error', (error) => finish(null, error.message));
          child.once('close', (code) => finish(code));
          if (capsule.bodyAbort.signal.aborted) onAbort();
        });
      };
      /** What a CODE delivery still lacks. Every body kind is asked to finish it in its own session. */
      const codeGap = async (reply: string): Promise<string | null> => {
        if (nothingToChange(reply)) return null;
        try {
          if (capsule.stopReason !== null) return `stopped: ${capsule.stopReason}`;
          await completeCodeReceipt(body.body!.artifactsDir, baseSha, args => host.git(worktree, args), runScene, capsule.bodyAbort.signal);
          if (capsule.stopReason !== null) return `stopped: ${capsule.stopReason}`;
          pushSlice(); fileCodeDeliverable(body.body!.artifactsDir, baseSha, args => host.git(worktree, args), checkSlice); return null;
        }
        catch (error) { return error instanceof Error ? error.message : String(error); }
      };
      /** What an in-process body still owes: its CODE delivery, a change to ship, or a PR. A blocked line owes evidence (blocked-claim.ts). */
      const artifactGap = async (reply: string): Promise<string | null> => {
        if (codeVerb) return codeGap(reply);
        if (copy) {
          const asked = [...memberGoal.matchAll(/^GRID_RECEIPT \S+$/gmu)].map(m => m[0]), said = reply.split('\n').map(l => l.trim());
          return !reply.replace(/^.*CHILD_HARNESS_END.*$/gmu, '').trim() ? 'there is no answer in your last reply' : asked.every(a => said.includes(a)) ? null : 'your last reply does not hold the block that was asked for. Write the whole block again, from its first line to GRID_END, and the end line after it';
        }
        if (doneArtifact === 'envelope') {
          const end = requireDoneArtifact({ state: 'done', turns: 1, sessionId: null, reply, reason: 'subagent completed' }, doneArtifact, null, () => null,
            () => { handbackArtifacts([worktree], body.body!.artifactsDir, baseSha, host.git); return readArtifactEnvelopes(body.body!.artifactsDir).envelopes.map(e => e.id); });
          return end.state === 'done' ? null : end.reason;
        }
        if (doneArtifact !== 'pr' || childResultWithoutPr(reply)) return null;
        const changed = host.git(worktree, ['status', '--porcelain']).trim() !== '' || ownCommits(args => host.git(worktree, args), baseSha) !== '0';
        // «I cannot open the pull request» with the work in the folder: the fleet opens it, so nothing is missing.
        const said = childHarnessEndLine(reply);
        if (changed && said?.state === 'blocked' && FLEET_STEP.test(said.text)) return null;
        if (!ship && !selfChecked) return !options.runBody ? doneArtifactGap(reply, checkPr) : prRefInReply(reply) ? null : 'no pull request is named in your last reply';
        return changed ? null : NO_CHANGE;
      };
      const decideRows = rowContinuation(typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : id, options.askDoctor ?? askDoctorHere(), settings?.rowsUnmoved ?? 2);
      /** The rows as they stood at the body's last answer: what could not be measured goes into its result, and one answer counts once. */
      let rowsAt: { readonly reply: string; readonly gap: string | null } | null = null, unmeasuredRows = '';
      let closing = false;
      const saysBlocked = (reply: string) => childHarnessEndLine(reply)?.state === 'blocked' || /^\W*BLOCKED:/m.test(reply);
      // BODY-RUNS-THE-REFUSING-RATCHETS: the rules files a server would refuse this commit for, asked while the body can still mend it.
      // One continuation at most, and only when one is left; whatever the check says after that, the commit ships and the end names it.
      // The check never becomes a reason of its own to block: its answer is a line of the end, not a row (rowsAt).
      let ratchetsAsked = false, ratchetsLine = '', ratchetsHead = '';
      // NO-CONFLICT-MARKER-SHIPS (12-31: three repairs in one hour stood on a file of their own with committed conflict markers). The
      // commit is looked at by the look the landing already uses (`conflictMarkerFiles`: a changed file with a `<<<<<<< ` or `>>>>>>> `
      // line). The body hears of it in the same one more turn as of the rules. A commit that still holds one is not «done»: its end
      // names the files, and the commit is kept as every unfinished one is.
      let markedFiles: readonly string[] = [];
      const markersIn = (head: string): readonly string[] => {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { conflictMarkerFiles } = require('../kit/fleet-conductor/index.js') as typeof import('../kit/fleet-conductor/index.js');
          return conflictMarkerFiles(worktree, baseSha, head) ?? [];   // null = the look could not run: nothing is concluded
        } catch (error) { emit({ kind: 'output', stream: 'stderr', text: `child harness conflict-marker look failed: ${String(error).slice(0, 200)}\n` }); return []; }
      };
      const markersAsk = (files: readonly string[]): string => [
        `${files.length} file${files.length === 1 ? '' : 's'} of your commit still hold${files.length === 1 ? 's' : ''} the markers of an unfinished merge (lines that start with <<<<<<< or >>>>>>>): ${files.slice(0, 12).join(', ')}${files.length > 12 ? `, and ${files.length - 12} more` : ''}.`,
        'Open each one, keep what both sides meant, take the marker lines out, and commit. A commit with such a line is not accepted as done.',
      ].join('\n');
      const ratchetsGap = async (canAsk: boolean): Promise<string | null> => {
        if (capsule.stopReason !== null) return null;
        let head = '';
        try { head = host.git(worktree, ['rev-parse', 'HEAD']).trim(); } catch { return null; }
        if (!head || head === baseSha || head === ratchetsHead) return null;   // no commit of its own · this commit was answered already
        markedFiles = markersIn(head);
        if (markedFiles.length) emit({ kind: 'output', stream: 'stdout', text: `child harness BODY_MARKERS ${markedFiles.length} file(s): ${markedFiles.slice(0, 12).join(', ')}\n` });
        const r = bodyCheck ? await bodyRatchets({ checkout: worktree, base: baseSha, policy: bodyCheck, run: checkEnv, signal: capsule.bodyAbort.signal }) : null;
        ratchetsHead = head; ratchetsLine = r?.line ?? '';
        if (r?.line) emit({ kind: 'output', stream: 'stdout', text: `child harness ${r.line}\n` });
        const slip = r?.state === 'red' ? bodyRatchetsAsk(r) : null, marked = markedFiles.length ? markersAsk(markedFiles) : null;
        if ((!slip && !marked) || ratchetsAsked || !canAsk) return null;
        ratchetsAsked = true;
        return [slip, marked].filter(Boolean).join('\n\n');
      };
      const bodyGap = async (reply: string, again = false, canAsk = false): Promise<string | null> => {
        if (codeVerb && closing && saysBlocked(reply)) return null;
        if (!again) rowsAt = null;
        const missing = await artifactGap(reply);
        // The end itself (`again`) keeps the short words: a repair that named a file is still one without a commit.
        const artifact = repair && !again && missing === NO_CHANGE ? repairAsk(reply) : missing;
        if (codeVerb && saysBlocked(reply)) { closing = true; return artifact ?? 'only your last line. The fleet checked your commit. If every done-when line is met, end with CHILD_HARNESS_END done. If not, name the line that is open'; }
        if (artifact || copy || (codeVerb && nothingToChange(reply))) return artifact;
        // A-REPAIR-HEARS-OF-A-SLIP-TOO: a repair leaves here without the rows of a goal, but its commit is asked the same rules first
        // (12-31: two of the first four slips that only the fleet's push caught were repairs, which never reached the check below).
        if (repair) return again ? null : await ratchetsGap(canAsk);
        if (again && rowsAt?.reply === reply) return rowsAt.gap;
        if (!again) { const slip = await ratchetsGap(canAsk); if (slip) return slip; }
        const rows = await openRows({ goal: memberGoal, checkout: worktree, reply, run: checkEnv, signal: capsule.bodyAbort.signal, runMs: settings?.rowRunMs });
        const next = await decideRows(rows);
        unmeasuredRows = next.kind === 'done' ? next.unmeasured ?? '' : '';
        const gap = next.kind === 'continue' ? next.next : next.kind === 'stop' ? next.reason : null;
        rowsAt = { reply, gap };
        return gap;
      };
      // A-GRAPH-BODY-HEARS-OF-A-SLIP-TOO (12-31: two of the first four slips that only the fleet's push caught were bodies on the graph
      // engine). Such a body ends inside its own walk of the graph, so `bodyGap` is not on its road. After a walk that ended done, its
      // commit is asked the same rules, once. A finding gives the graph one more walk, with the finding (masked, size-limited data in
      // the fence, as every body gets it) under its goal. Whatever the second walk does, the first «done» stands: the check never
      // holds or loses the work, and the end names what it found.
      const runGraphOnce = async (): Promise<ChildHarnessContinueResult> => {
        const first = await runGraphPass();
        if (first.state !== 'done' || workGraph || copy) return first;
        let slip: string | null = null;
        try { slip = await ratchetsGap(true); } catch (error) { slip = null; emit({ kind: 'output', stream: 'stderr', text: `child harness graph extra walk: the rules could not be asked: ${String(error).slice(0, 200)}\n` }); }
        if (!slip || capsule.stopReason !== null) return first;
        const goalPath = join(body.body!.scratchDir, engineSettings.goalFile);
        try { writeFileSync(goalPath, `${readFileSync(goalPath, 'utf8').trimEnd()}\n\n${slip}\n`); } catch (error) { emit({ kind: 'output', stream: 'stderr', text: `child harness graph extra walk: the goal file could not be written: ${String(error).slice(0, 200)}\n` }); return first; }
        emit({ kind: 'output', stream: 'stdout', text: 'child harness graph walks once more for the rules slip\n' });
        let second: ChildHarnessContinueResult | null = null;
        try { second = await runGraphPass(); } catch (error) { second = null; emit({ kind: 'output', stream: 'stderr', text: `child harness graph extra walk: the second walk broke: ${String(error).slice(0, 200)}\n` }); }
        try { await ratchetsGap(false); } catch (error) { emit({ kind: 'output', stream: 'stderr', text: `child harness graph extra walk: the rules could not be asked after it: ${String(error).slice(0, 200)}\n` }); }
        return second?.state === 'done' ? second : first;
      };
      /** HQ opens or updates the PR of a shipped capsule, so its body owes a change instead of a PR. */
      const shipped = async (end: ChildHarnessContinueResult): Promise<ChildHarnessContinueResult> => {
        if (capsule.stopReason !== null) return { ...end, state: 'blocked', reason: `stopped: ${capsule.stopReason}` };
        if (codeVerb && end.state === 'done' && saysBlocked(end.reply)) return { ...end, state: 'blocked', reason: 'the body committed its work and says the goal is still blocked' };
        const open = end.state === 'done' ? await bodyGap(end.reply, true) : null;
        // A repair that changed nothing and does not say why is no answer: it ends under that name, and its words, if any, go with it.
        const gap = repair && open === NO_CHANGE && !saysWhy(end.reply) ? NO_REASON : open;
        return gap ? { ...end, state: 'blocked', reason: gap.startsWith(GAVE_UP) ? gap : `done without artifact: ${gap} (${end.reason})` } : end;
      };
      const blockedCheck = blockedEvidence({ goal: memberGoal, artifactsDir: body.body!.artifactsDir, git: args => host.git(worktree, args) });
      const runBody = async (): Promise<ChildHarnessContinueResult> => {
        firstStart.resolve();
        onPid?.(process.pid);
        turnNo = 1;
        // The body may need more than one turn; the loop itself belongs to the in-process driver.
        const end = await options.runBody!({ goal: memberGoal, ...(typeof params.goalId === 'string' && params.goalId.trim() ? { goalId: params.goalId.trim() } : {}), workdir: { ...body, env }, cwd: worktree, signal: capsule.bodyAbort.signal,
          continues: cap, most, unfinished: (reply, more) => bodyGap(reply, false, more?.open === true) });
        turnNo = end.turns; capsule.brains = end.brains;
        capsule.out += end.reply;
        if (capsule.stopReason !== null) return { ...end, state: 'blocked', reason: `stopped: ${capsule.stopReason}` };
        if (codeVerb && end.state === 'done' && saysBlocked(end.reply)) return { ...end, state: 'blocked', reason: 'the body committed its work and says the goal is still blocked' };
        if ((ship || selfChecked) && doneArtifact === 'pr') return shipped(end);
        const checked = requireDoneArtifact(end, doneArtifact, prRefInReply(end.reply), checkPr, () => {
          handbackArtifacts([worktree], body.body!.artifactsDir, baseSha, host.git);
          return readArtifactEnvelopes(body.body!.artifactsDir).envelopes.map(e => e.id);
        });
        return checked.state === 'done' && doneArtifact === 'envelope'
          ? { ...checked, reply: `${checked.reply} · artifacts: ${body.body!.artifactsDir}` } : checked;
      };
      const completed = (options.runBody ? runBody() : engine === 'graph' ? runGraphOnce() : continueChildHarness({
        goal: memberGoal,
        policy: { continueCap: cap, mostCap: most, argv: template },
        run: runTurn,
        // A CODE member's push is the fleet's, in codeGap. The note of an earlier refused push would keep it from being tried again.
        repairFeedback: () => codeVerb ? null : pushFeedback(pushDir),
        stopped: () => capsule.stopReason,
        onTurn: (turn, limit) => emit({ kind: 'output', stream: 'stdout', text: `child harness turn ${turn}/${limit} ended (cap from ${bound})\n` }),
        judgeBlocked: (reply, continued) => {
          const at = host.git(worktree, ['rev-parse', 'HEAD']).trim(), claim = judgeBlockedClaim({ said: reply, continued, check: blockedCheck });
          // The commit of a body that stays blocked does not leave this host; the fleet pushes the one of a body that ends with done.
          debug.log('capsule.workspace', 'blocked-claim', { body: id, accepted: claim.accept, ...(claim.accept ? { kind: claim.kind, evidence: claim.evidence.slice(0, 200) } : {}) });
          return claim.accept ? claim : { accept: false, next: !codeVerb ? claim.next : `${at !== baseSha ? `Your work is committed at ${at.slice(0, 12)}; the fleet checks and pushes it once you end with done, so an unpushed commit is no blocker. Then write ${CODE_RECEIPT}.` : 'Nothing is committed yet.'} ${claim.next}` };
        },
        mark: () => folderMark(worktree, args => host.git(worktree, args)),
        rejectDone: (reply, more) => bodyGap(reply, false, more?.open === true),
      }).then((end) => { capsule.brains = end.brains; return end; }).then((end) => (ship || selfChecked) && engine === 'agent' && doneArtifact === 'pr' ? shipped(end) : requireDoneArtifact(end, copy ? null : doneArtifact, selfChecked ? null : prRefInReply(end.reply), checkPr, () => {
        try { handbackArtifacts([worktree, ...nestedWorktrees(worktree)], body.body!.artifactsDir, baseSha, host.git); } catch { /* the envelope read below decides */ }
        return readArtifactEnvelopes(body.body!.artifactsDir).envelopes.map((e) => e.id);
      }))).catch((error: unknown): ChildHarnessContinueResult => ({
        state: 'blocked', turns: turnNo, sessionId: null, reply: '',
        reason: error instanceof Error ? error.message : String(error),
      })).then((said): ChildHarnessContinueResult => {
        // Every kind of body ends here: with a row still red it is not done, whichever door asked it.
        const red = said.state === 'done' ? rowsAt?.gap : null;
        const end = red ? { ...said, state: 'blocked' as const, reason: red.startsWith(GAVE_UP) ? red : `${GAVE_UP}: ${red}` }
          : unmeasuredRows && said.state === 'done' ? { ...said, reply: `${said.reply}\n${unmeasuredRows}` } : said;
        // The last commit the look saw still holds conflict markers: not done, whoever asked. The end names the files.
        if (end.state === 'done' && markedFiles.length) {
          const reason = `${GAVE_UP}: conflict markers left in ${markedFiles.slice(0, 12).join(', ')}${markedFiles.length > 12 ? `, and ${markedFiles.length - 12} more` : ''}`;
          return { ...end, state: 'blocked' as const, reason, reply: `${end.reply}\nBODY_MARKERS ${markedFiles.length} file(s): ${markedFiles.slice(0, 12).join(', ')}` };
        }
        return ratchetsLine && end.state === 'done' ? { ...end, reply: `${end.reply}\n${ratchetsLine}` } : end;
      }).then((end): ChildHarnessContinueResult => {
        if (codeVerb && end.state === 'done') {
          const there = nothingToChange(end.reply);
          if (there) {
            fileNothingToChange(body.body!.artifactsDir, baseSha, there);
            return { ...end, reply: `${end.reply}\nNothing to change, already there: ${there}\nCAPSULE_NO_CHANGE ${typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`} base=${baseSha}` };
          }
          try {
            pushSlice(); // a graph runs once and never asks codeGap
            const d = fileCodeDeliverable(body.body!.artifactsDir, baseSha, args => host.git(worktree, args), checkSlice);
            capsule.code = d;
            return { ...end, reply: `${end.reply}\nCODE ${d.branch} ${d.base}..${d.head}` };
          } catch (error) { return { ...end, state: 'blocked', reason: `CODE validation failed: ${String(error)} · the body's last line: ${end.reply.trim().split('\n').at(-1)?.slice(0, 200) || 'none'}` }; }
        }
        // CELL-SPLITTER-THROUGH-DOOR (r1 must 2): a split child's «done» is its PR head carrying every proof shard the door scaffolded —
        // read from that head's tree (a shard the child deleted or never committed is missing there) · unreadable head = not done
        if (!splitShards.length || end.state !== 'done' || !repo) return end;
        // Check the checkout delivery will actually ship, including a graph's nested worktree.
        const ownCheckout = ship || selfChecked ? salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, salvagePolicy?.remote ?? 'origin', (cwd, args) => host.git(cwd, args)) : null;
        const gap = splitShardGap(splitShards, end.reply, capsule.outputPr, repo, host, ownCheckout);
        return gap ? { ...end, state: 'blocked' as const, reason: `${gap} (${end.reason})` } : end;
      });
      const repairMark = () => {
        if (options.repairMark !== undefined) return options.repairMark;
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          return (require('../land-graph/review-hold.js') as typeof import('../land-graph/review-hold.js')).loadReviewHoldPolicy().absenceRepairPush ?? null;
        } catch { return null; }
      };
      /** SUBAGENT-RESULT-SECURITY: why this subagent's result may not leave the capsule. Its work stays as the checkpoint the next body resumes. */
      let resultRefusal: string | null = null;
      const deliver = (initial: ChildHarnessContinueResult) => Promise.resolve(initial).then((end) => {
        if (options.runBody && repo) {
          const at = salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, salvagePolicy?.remote ?? 'origin', (cwd, args) => host.git(cwd, args));
          for (const checkout of new Set([worktree, at])) resultRefusal ??= securityResultRefusal(checkout, comparison ?? baseSha, undefined, { policyPath: options.security4PolicyPath, mainUrl });
          if (resultRefusal) {
            // The receipt names what the body sent by itself; its reply is not passed on, so no harvest reads a result or a PR from it.
            const opened = prRefInReply(end.reply);
            // Kept beside the checkout only, so that a person can read why the body stopped.
            try { writeFileSync(join(body.body!.artifactsDir, 'refused-reply.txt'), end.reply); } catch (error) { debug.log('fleet-child', 'refused-reply-not-kept', { id, error: String(error) }); }
            resultRefusal += ` · ${exportedBranches(at, baseSha, salvagePolicy?.remote ?? 'origin')}${opened ? ` · PR named by the body: ${opened}` : ''}`;
            // A dirty or ambiguous checkout cannot be rejudged as a commit-only result. Keep the old refusal in that case.
            try {
              const checkouts = [...new Set([worktree, at])];
              const heads = checkouts.map(cwd => {
                if (host.git(cwd, ['status', '--porcelain', '--untracked-files=all']).trim()) throw Error('dirty checkout');
                return host.git(cwd, ['--no-replace-objects', 'rev-parse', '--verify', 'HEAD^{commit}']).trim();
              });
              const head = heads[0]!;
              if (!/^[a-f0-9]{40}$/.test(head) || heads.some(x => x !== head)) throw Error('ambiguous head');
              const ref = `refs/elanous/refused/${randomUUID()}`;
              host.git(repo, ['update-ref', ref, head, '0000000000000000000000000000000000000000']);
              resultRefusal += ` · body-end=${end.state} refused-commit=${head} refused-ref=${ref}`; // HQ sends a finished result only
            } catch { /* no trusted commit to rejudge */ }
            capsule.code = undefined; capsule.outputPr = null;
            emit({ kind: 'output', stream: 'stdout', text: `child harness ${resultRefusal}\n` });
            return { ...end, state: 'blocked' as const, reason: resultRefusal, reply: '' };
          }
        }
        return end;
      }).then(async (end) => {
        // CHILD-HARNESS-REPAIR-ON-PR-BRANCH: the child's commits go back to the PR branch (a done run only · never forced) and the
        // change is judged by that branch's head, not by this worktree — then the CHILD_RESULT line names the new head
        if (resultRefusal || ship || !repair || !repairPolicy || !repo) return end;
        const stopped = capsule.stopReason !== null;
        // FLEET-BATCH-PR-REPAIR-NO-COMMIT: the worktree-only completion's uncommitted repair is committed in its checkout first (C1) ·
        // the PR is read once more right before the push (E2: landed / closed meanwhile = no push)
        const target = repair;
        const mark = repairMark();
        const wanted = !stopped && (!!recovered || (options.repairPushDecision ?? ((e, p) => repairPushStage(e, p) !== null))(end, repairPolicy));
        const r = repairPushBack({ target, recoverySource, checkouts: [...capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), worktree], remote: repairPolicy.remote, repo,
          push: wanted && mark !== null, ...(recovered || stopped ? {} : { commitMessage: repairCommitMessage(repairPolicy, target) }),
          ...(mark ? { mark: { ...mark, subject: `repair #${target.pr}: auto-repair push mark (from ${target.head.slice(0, 12)}${end.state === 'done' ? '' : ' · tests red'})` } } : {}),
          ...(wanted && !mark ? { noPushWhy: 'the auto-repair push mark policy is unreadable — not pushed (fail closed)' } : {}),
          ops: { git: deliveryGit, ...(host.prHead ? { prState: () => host.prHead!(target.pr, repo)?.state ?? null } : {}) } });
        emit({ kind: 'output', stream: 'stdout', text: `child harness ${r.line}\n` });
        const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
        return endAfterRepair(end, repair, r, goalId);
      }).then(async (end) => {
        // CHILD-HARNESS-SALVAGE-PUSH: leftover work is committed · pushed · opened as a draft PR BEFORE cleanup (one path with the
        // artifact check above) — a supervisor's stop is never pushed · a failing salvage is named and the worktree stays.
        // CHILD-HARNESS-TIMEOUT-SALVAGE: a goal-timeout stop is salvaged like a budget end (only a supervisor's stop is not pushed),
        // from the checkout that holds the work (the graph engine commits in its own self-implement checkout).
        const supervisorStop = capsule.stopReason !== null && !isGoalTimeoutStop(capsule.stopReason);
        // SPOT-SHIP-VIA-HQ: a ship-mode capsule never pushes — its work goes on a local branch HQ fetches (a supervisor's stop is not kept)
        // Its first process has ended; a tool it started may still write until the stop is through.
        const quietSec = checkpointer && capsule.stopReason === 'infra_interrupted' && end.state !== 'done' ? options.spotCheckpointPolicy?.capsule.interruption.quietSec ?? loadSpotCheckpointPolicy(spotCheckpointPolicyPath(codeRoot)).capsule.interruption.quietSec : 0;
        const quiet = quietSec > 0 && (await capsule.treeStop?.catch(() => null))?.terminated !== false && await Promise.resolve()
          .then(() => (host.workspaceQuiet ?? folderQuiet)(worktree, quietSec))
          .then(value => value === true, error => { emit({ kind: 'output', stream: 'stderr', text: `child harness workspace probe failed: ${String(error).slice(0, 200)}\n` }); return false; });
        checkpointer?.stop(end.state === 'done', quiet);
        if (resultRefusal) return end;
        if (ship) {
          if (supervisorStop) return end;
          const at = salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, salvagePolicy?.remote ?? 'origin', (cwd, args) => host.git(cwd, args));
          const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
          const stoppedByClock = isGoalTimeoutStop(capsule.stopReason) || (capsule.stopReason === null && /terminal (?:timed-out|soft-stopped) \(failed\)/.test(end.reason));
          let committedHead: string | null = null;
          if (!repair && stoppedByClock) try {
            host.git(at, ['merge-base', '--is-ancestor', baseSha, 'HEAD']);
            if (Number(ownCommits(args => host.git(at, args), baseSha)) > 0) committedHead = host.git(at, ['rev-parse', 'HEAD']).trim();
          } catch { /* no verified committed work */ }
          const mark = repair ? repairMark() : null;
          if (repair && !mark) return { ...end, state: 'blocked' as const, reason: 'repair mark policy unreadable' };
          // The same rule as a host that pushes by itself: a repair whose own tests stayed red still reaches its PR, marked red.
          const red = !!repairPolicy && capsule.stopReason === null && end.state !== 'done' && (!!recovered || repairPushStage(end, repairPolicy) !== null);
          const s = shipLocal({ ...(repair && mark ? { repair: { pr: repair.pr, mark, ...(comparison ? { main: comparison } : {}), ...(red ? { red } : {}), ...(end.repairTestsNotFinished ? { notFinished: true } : {}) } } : {}), id, goalId, goal: input.goal ?? '', baseSha, end, policy: ship, beforeShip: (head) => checkShipHead(at, pushDir, head), git: (args) => host.git(at, args, undefined, { GIT_COMMITTER_NAME: batchCommitterName(body.run, typeof params.goalId === 'string' ? params.goalId : undefined, input.goal ?? '') }) });
          if (s.line !== 'nothing to ship') emit({ kind: 'output', stream: 'stdout', text: `child harness ${s.line}\n` });
          if (repair && !s.branch) return { ...end, state: 'blocked' as const, reason: end.state === 'done' ? s.line : `${end.reason} · ${s.line}` };
          const shipped = endAfterShip(end, s);
          // the second net: the push check shipped a commit with red rules checks, and the end did not say so yet
          const redAtPush = s.head && !shipped.reply.includes('BODY_RATCHETS red') ? shippedRatchetsRed(pushDir, s.head) : null;
          const kept = redAtPush ? { ...shipped, reply: `${shipped.reply}\n${redAtPush}` } : shipped;
          if (committedHead && s.branch && s.head && /^[a-f0-9]{40}$/i.test(s.head)) try {
            host.git(at, ['merge-base', '--is-ancestor', committedHead, s.head]);
            return { ...kept, reply: `${kept.reply}\nCHILD_CLOCK_LOCAL goal=${goalId} head=${s.head} branch=${s.branch}` };
          } catch { /* never export an unrelated head */ }
          return kept;
        }
        if (codeVerb || repair || (aside && checkpointer) || doneArtifact === 'envelope' || !salvagePolicy || !host.openDraftPr || !needsSalvagePush(end, supervisorStop)) return end; // a document body never opens a PR · a repair's work goes to its PR branch
        const at = salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, salvagePolicy.remote, (cwd, args) => host.git(cwd, args));
        const clockStopped = isGoalTimeoutStop(capsule.stopReason) || (capsule.stopReason === null && /terminal (?:timed-out|soft-stopped) \(failed\)/.test(end.reason));
        let committedHead: string | null = null;
        if (clockStopped) try {
          host.git(at, ['merge-base', '--is-ancestor', baseSha, 'HEAD']);
          const count = Number(ownCommits(args => host.git(at, args), baseSha, 'HEAD', salvagePolicy.remote));
          const head = host.git(at, ['rev-parse', 'HEAD']).trim();
          if (count > 0 && /^[a-f0-9]{40}$/i.test(head)) committedHead = head;
        } catch { /* an unmeasured head is never handed over as committed work */ }
        const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
        // Unfinished work is saved as a draft whatever its types say (12-23: a body cut at 85 min lost its place, because the check of the save had no PWA types).
        if (pushDir) typesElsewhere(pushDir);
        const salvageGit = (args: readonly string[]) => deliveryGit(at, args, { GIT_COMMITTER_NAME: batchCommitterName(body.run, typeof params.goalId === 'string' ? params.goalId : undefined, input.goal ?? '') });
        const after = afterPregate;
        salvagedPreGated = false;
        let pregate: SalvagePregateProof | undefined;
        if (!recovered && capsule.stopReason === null && after && !outerChecksOnly && (end.state === 'done' || end.reason.startsWith('done without artifact'))) {
          try {
            commitSalvageWork(id, input.goal ?? '', end, salvageGit);
            const ahead = ownCommits(salvageGit, baseSha, 'HEAD', salvagePolicy.remote);
            const head = /^[1-9]\d*$/.test(ahead) ? salvageGit(['rev-parse', 'HEAD']).trim() : '';
            if (/^[a-f0-9]{40}$/i.test(head) && head !== baseSha) {
              const outcome = await after(at, head);
              if (outcome.state === 'ready') {
                const postHead = salvageGit(['rev-parse', 'HEAD']).trim();
                const dirtyAfter = salvageGit(['status', '--porcelain']).trim();
                if (postHead === head && !dirtyAfter) {
                  capsule.out += `${outcome.line}\n`;
                  emit({ kind: 'output', stream: 'stdout', text: `${outcome.line}\n` });
                  pregate = { green: true, status: outcome.status, host: outcome.host };
                } else {
                  const reason = 'capsule pregate invalidated: worktree changed after pregate';
                  capsule.out += `${reason}\n`;
                  emit({ kind: 'output', stream: 'stderr', text: `${reason}\n` });
                  pregate = { green: false, reason };
                }
                salvagedPreGated = true;
              } else if (outcome.state === 'draft') {
                const reason = outcome.line.trim() || `capsule pregate ${outcome.state}`;
                capsule.out += `${reason}\n`;
                emit({ kind: 'output', stream: 'stdout', text: `${reason}\n` });
                pregate = { green: false, reason };
                salvagedPreGated = true;
              } else {
                salvagedPreGated = true;
              }
            }
          } catch (error) {
            const reason = `capsule pregate failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
            capsule.out += `${reason}\n`;
            emit({ kind: 'output', stream: 'stderr', text: `${reason}\n` });
            pregate = { green: false, reason };
            salvagedPreGated = true;
          }
        }
        const s = salvagePush({ id, goalId, goal: input.goal ?? '', baseSha, end, policy: salvagePolicy,
          ...(pregate ? { pregate } : {}),
          record(receipt) {
            try {
              mkdirSync(capsule.salvageDir, { recursive: true });
              const head = host.git(at, ['rev-parse', 'HEAD']).trim();
              const row = { id, remote: salvagePolicy.remote, head, ...receipt };
              appendFileSync(join(capsule.salvageDir, 'salvage.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 });
            } catch (error) {
              emit({ kind: 'output', stream: 'stderr', text: `Could not record salvage ${receipt.stage} for ${receipt.branch}: ${String(error)}\n` });
            }
          },
          ops: { git: salvageGit, openDraftPr: (pr) => host.openDraftPr!(at, { ...pr, body: [pr.body, tableOf(), cuts].filter(Boolean).join('\n\n') }) } });
        if (isGoalTimeoutStop(capsule.stopReason) && !s.prUrl && s.line !== 'nothing to salvage') {
          capsule.timeoutSalvageFailure = { path: at, reason: s.line };
        }
        if (s.line !== 'nothing to salvage') emit({ kind: 'output', stream: 'stdout', text: `child harness ${s.line}\n` });
        const salvagedNo = s.pushed && s.prUrl ? prRefInReply(s.prUrl) : null;
        if (salvagedNo && repo && s.branch) { capsule.outputPr = `${repo}#${salvagedNo}`; salvaged = { checkout: at, branch: s.branch }; }
        const saved = endAfterSalvage(end, s);
        if (committedHead && salvagedNo && s.branch) {
          // A salvage commit may include dirty work; the pushed head must still descend from the measured commit.
          try {
            const pushedHead = host.git(at, ['rev-parse', 'HEAD']).trim();
            host.git(at, ['merge-base', '--is-ancestor', committedHead, pushedHead]);
            if (/^[a-f0-9]{40}$/i.test(pushedHead)) return { ...saved, reply: `${saved.reply}\nCHILD_CLOCK_CONTINUE pr=${salvagedNo} head=${pushedHead} branch=${s.branch}` };
          } catch { /* an unreadable ancestry stays incomplete */ }
        }
        return saved;
      });
      capsule.ended = completed.then(async initial => {
        // BODY-WRAP: work the body left open is asked for before anything is delivered; every other end is delivered first, as before.
        let ended = initial;
        const openWork = async (): Promise<string | null> => ended.state !== 'done' && /blocked on (?:access|decision|other-pr|server): |gave up with work left|the body ended blocked: /.test(ended.reason)
          && !(FLEET_STEP.test(childHarnessEndLine(ended.reply)?.text ?? '') && await artifactGap(ended.reply) === null) ? ended.reason : null;
        // The check node decides about a change of product code. Until it has passed, nothing of it leaves this host as finished work.
        const workAt = () => salvageCheckout(worktree, capsuleCheckouts(worktree, (c, a) => host.git(c, a)), baseSha, salvagePolicy?.remote ?? 'origin', (c, a) => host.git(c, a));
        const workGit = (args: string[]) => host.git(workAt(), args);
        let checkedTree = '', cannotCheck = false, proved: { readonly tree: string; readonly seen: Awaited<ReturnType<typeof selfCheck>> } | null = null;
        // The check holds for the files it ran on. Files that changed after it are not checked.
        const workTree = () => workGit(['rev-parse', `${folderCommit(workGit)}^{tree}`]).trim();
        const unchecked = (): boolean => selfChecked && workTree() !== checkedTree && productFiles(workGit, baseSha, folderCommit(workGit)).length > 0;
        /** Checked work without a pull request is done: the fleet opens it. Unchecked work gets a draft too, and stays unfinished. */
        const handOver = (): ChildHarnessContinueResult => {
          if (!selfChecked || capsule.stopReason !== null) return ended;
          const said = ended.state === 'done' || ended.reason.startsWith('done without artifact');
          if (unchecked()) return { ...ended, state: 'blocked', reason: `${said ? '' : `${ended.reason} · `}${cannotCheck ? 'the self-check could not run' : 'the self-check did not pass'}` };
          if (capsule.outputPr || !(checkedTree || said)) return ended;
          const why = checkedTree ? 'the self-check passed' : 'no product code to prove';
          return ship ? { ...ended, state: 'done', reason: why } : { ...ended, state: 'blocked', reason: `done without artifact: ${why}, the fleet opens the pull request` };
        };
        let delivered = !(wrapped && repo && pushDir && (await openWork() || unchecked()));
        let result = delivered ? await deliver(selfChecked ? handOver() : initial) : initial;
        const agent = policy.runtimes.eln;
        // A CODE member pushes its own branch and reads the refusal there; every other body gets the parent's refusal back.
        const canAsk = !!initial.sessionId && (options.runBody ? !codeVerb : !!agent);
        if (!canAsk && !wrapped) return result;
        if (!repo || !pushDir || !(pushFeedback(pushDir) || wrapped)) return result;
        // The graph/agent may already have exited when the parent tries to publish. Repair the rejected checkout
        // under the same process-group stop and turn budget, then repeat the normal delivery (including PR state checks).
        const limits = settings ?? options.continueSettings ?? loadChildHarnessContinueSettings(policyPath);
        const budget = childHarnessContinueCap(limits, parseChildHarnessBudget(input.budget)).cap;
        // The hook names its folder by the real path; the driver may hold it through a link (macOS /var).
        const ownCheckout = (path: string) => [worktree, ...capsuleCheckouts(worktree, (c, a) => host.git(c, a))].some(own => own === path || (existsSync(own) && realpathSync(own) === path));
        // A harness graph ends with the number of its run, which no agent can go on in. Its first repair is a new conversation that reads the goal.
        let talk = engine === 'graph' && !options.runBody ? null : initial.sessionId;
        /** null = the same session ended its repair turn · a word = it could not. */
        const askBody = async (checkout: string, words: string, stop: AbortSignal = capsule.bodyAbort.signal, work = false): Promise<string | null> => {
          const prompt = `${work ? 'Go on with the goal' : 'Repair and commit'} in this checkout only. The harness owns push and PR creation.\n${words}`;
          if (options.runBody) {
            const fixed = await options.runBody({ goal: memberGoal, ...(typeof params.goalId === 'string' && params.goalId.trim() ? { goalId: params.goalId.trim() } : {}), workdir: { ...body, env }, cwd: worktree, signal: stop, repair: { sessionId: initial.sessionId!, feedback: prompt } });
            turnNo += fixed.turns; capsule.out += fixed.reply; if (fixed.reply) capsule.lastReply = fixed.reply; if (fixed.brains) capsule.brains = fixed.brains;
            if (work) {
              const gap = fixed.state === 'done' ? await bodyGap(fixed.reply) : null;
              ended = { ...ended, state: gap ? 'budget' : fixed.state, reason: gap ?? fixed.reason, reply: fixed.reply || ended.reply };
            }
            return fixed.state === 'done' && capsule.stopReason === null ? null : fixed.reason;
          }
          const fixed = await runTurn(withContractEln(body, wrapped ? childHarnessArgv(agent!, talk ? prompt : `${memberGoal}\n\nAnother body worked on this goal in this checkout. Its commits and files are here: read them first.\n${prompt}`, talk) : fillRuntimeArgv(agent!, { goal: prompt, model: null })), checkout);
          talk = parseChildHarnessTurn(fixed.out, fixed.exitCode).sessionId ?? talk;
          if (work) {
            const reply = parseChildHarnessTurn(fixed.out, fixed.exitCode).reply, said = childHarnessEndLine(reply);
            const claim = said?.state === 'blocked' ? judgeBlockedClaim({ said: reply, continued: turnNo, check: blockedCheck }) : null;
            ended = { ...ended, reply: reply || ended.reply, state: said?.state ?? 'budget',
              reason: claim ? claim.accept ? `blocked on ${claim.kind}: ${claim.evidence}` : `gave up with work left: ${said!.text}` : said?.text ?? 'the turn ended without a result' };
          }
          return fixed.exitCode === 0 && capsule.stopReason === null ? null : `exit ${fixed.exitCode}`;
        };
        let walked = '';   // the trail of the walk, first in the answer of the body
        if (wrapped) {
          // BODY-WRAP: the steps before the work are done, so the walk names them and judges from the work on, refused or not. Its own count of
          // repairs replaces the turns the body's work has spent; a stop of the goal ends it as before.
          const git = (args: string[]) => host.git(pushFeedback(pushDir)?.checkout ?? worktree, args).trim();
          const spent = turnNo, workDone = Date.now();
          let stale = !delivered, before: FolderMark | null = null, tries = 0;   // stale = a repair ran after the last delivery
          const made = (): boolean => [...new Set([worktree, ...capsuleCheckouts(worktree, (c, a) => host.git(c, a))])].filter(existsSync)
            .some(at => host.git(at, ['status', '--porcelain']).trim() !== '' || ownCommits(args => host.git(at, args), baseSha) !== '0');
          const trail: string[] = [];   // goes back in the reply: the run record stays on a pad whose state is removed with the batch
          let wrongLine: ReturnType<typeof readConditions>['wrong'], amended = false;
          const conditionsNow = () => { const at = workAt(); return readConditions(body.body!.artifactsDir, authored.lines, file => { try { return readFileSync(join(at, file), 'utf8'); } catch { return null; } }); };
          const other = options.askBrain || otherCompany(env) ? (prompt: string, ms = (options.wrapPolicy ?? loadWrapPolicy)().authorMs) => askBrain(prompt, ms, true) : null;
          const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
          /** The self-check of the folder as it is, once for the same files. */
          const proveNow = async (): Promise<Awaited<ReturnType<typeof selfCheck>>> => { const tree = workTree(); if (proved?.tree === tree) return proved.seen;
            const seen = await selfCheck({ git: workGit, checkout: workAt(), base: baseSha, dir: body.body!.artifactsDir, runMs: (options.wrapPolicy ?? loadWrapPolicy)().checkRunMs, run: checkEnv, signal: capsule.bodyAbort.signal });
            if (seen.no === null) proved = { tree, seen }; return seen; };
          const six = selfChecked && canAsk ? createTriage({ id: goalId, goal: goalText, guarded: guarded(goalText), lines: () => authored.lines, setLines: lines => { authored = { ...authored, lines }; }, read: conditionsNow,
            source: file => { try { return readFileSync(join(workAt(), file), 'utf8'); } catch { return null; } }, said: () => ended.reply, ask: other,
            changed: () => productFiles(workGit, baseSha, folderCommit(workGit)).length > 0, keepsTests: () => keepsTests(workGit, baseSha, folderCommit(workGit)),
            passes: async () => (await proveNow()).no === null, green: scene => sceneGreen(scene, (options.wrapPolicy ?? loadWrapPolicy)().checkRunMs), scenes: (contractOf(goalText)?.core ?? []).flatMap(c => c.proof.kind === 'sim' ? [c.proof.ref] : []),
            landed: on => { workGit(['fetch', '-q', '--no-tags', '--refmap=', 'origin', 'refs/heads/main']);
              const word = new RegExp(`(?<![\\w#-])${on.replaceAll('-', '\\-')}(?![\\w-])`, 'u');
              return workGit(['log', '-2000', '--format=%h %s', '--fixed-strings', `--grep=${on}`, 'FETCH_HEAD']).split('\n').find(l => word.test(l))?.split(' ')[0] ?? null; },
            missing: prerequisiteWords() }) : null;
          if (six) tableOf = six.report;
          const walk = await Promise.resolve().then(() => runBodyWrap({
            ...(six ? { rejudge: six.rejudge, triage: six.triage } : {}),
            // A body without a session of its own cannot go on in it: the walk is still recorded, and its refusal goes to a person.
            acts: initial.sessionId && (options.runBody || agent) ? codeVerb ? ['continue'] : ['body', 'retry', 'continue', 'author'] : codeVerb ? [] : ['retry'], turns: () => turnNo - spent, unchecked,
            step: async name => {
              // Any other way the delivery failed is the PR step's word: a walk that ends in done has delivered.
              if (name === 'pr') return result.state === 'done' || salvaged ? null : result.reason || `the delivery ended ${result.state}`;
              // Nothing written and not said to be done: the work itself failed. The steps after it would only find an empty branch.
              if (name === 'work') return await openWork() ? `${ended.reason}\nThe goal is still open. Take its next step now with a tool call, and go on until the delivery exists${codeVerb ? ` and ${CODE_RECEIPT} is written` : ''}.`
                : result.state === 'done' || capsule.outputPr || salvaged || made() || (repair && causeElsewhere(ended.reply)) ? null
                : `no new commit: the body ended ${ended.state} and changed no file. Write the change of the goal in ${worktree} and commit it.`;
              if (name === 'check') {
                if (!unchecked()) return null;
                const said = conditionsNow();
                wrongLine = said.wrong;
                if (said.no) return said.no;
                const tree = workTree(), { no, report } = await proveNow();
                if (no === null) { checkedTree = tree; cuts = report; }
                return no;
              }
              if (name !== 'push') return null;
              if (stale && capsule.stopReason === null) { result = await deliver(handOver()); delivered = true; }
              stale = false;
              return pushFeedback(pushDir)?.message.split('\n').slice(0, -1).join('\n') ?? null;
            },
            repair: async (refusal, ask, wallMs) => {
              const checkout = pushFeedback(pushDir)?.checkout ?? worktree;
              before = null; stale = true;
              if (capsule.stopReason !== null || !ownCheckout(checkout)) return 'the goal was stopped or its folder is gone';
              before = markFolder(git);
              if (refusal.act === 'author' && wrongLine) {
                const wrong = wrongLine, why = await amend(goalText, wrong, other, Math.min(wallMs, (options.wrapPolicy ?? loadWrapPolicy)().authorMs));
                amended = true;
                if (why === null) authored = { ...authored, lines: authored.lines.map(l => l.id === wrong.line.id ? { id: l.id, text: wrong.instead } : l) };
                ask = why === null ? `The condition ${wrong.line.id} is now: ${wrong.instead}\nProve this line and name its proof.` : `The condition ${wrong.line.id} stays as it is (${why}): ${wrong.line.text}\nDo its work, prove it and name its proof.`;
              }
              return refusal.act === 'retry' ? null : askBody(checkout, ask, AbortSignal.any([capsule.bodyAbort.signal, AbortSignal.timeout(wallMs)]), refusal.step === 'work' || refusal.step === 'check');
            },
            fact: name => {
              const known = capsule.outputPr ?? (!selfChecked && result.state === 'done' && prRefInReply(result.reply) ? `#${prRefInReply(result.reply)} as the body says` : null);
              if (name === 'push') return known ? undefined : { why: made() ? 'no refusal was seen' : 'nothing to push: the body says no change is needed' };
              if (name === 'pr') return { why: known ?? 'no PR of this body is known' };
              const why = { pick: id, place: `${hostname()} ${launchEnv.ELANOUS_LLM_MODEL ?? 'own brain'}`, prepare: `base ${baseSha.slice(0, 12)} · handover ${handover.reason}`, author: selfChecked ? `${authored.lines.length} conditions ${authored.state}, ${authored.calls} calls, ${Math.round(authored.ms / 1000)}s` : 'not for this body', start: `session ${initial.sessionId ?? 'none'}`,
                work: `${initial.state} after ${turnNo} turns, ${Math.round((workDone - workSince) / 1000)}s`, check: cuts ? 'red without each cut' : 'no product code to prove', commit: ownCommits(args => host.git(worktree, args), baseSha) !== '0' ? git(['rev-parse', '--short=12', 'HEAD']) : made() ? 'files not committed yet' : 'none' }[name];
              return { before: name === 'author' ? !amended : !stale || (name !== 'work' && name !== 'check' && name !== 'commit'), why };
            },
            undo: async () => {
              return !before || restoreFolder(git, before, `refs/body-wrap/${id}/${++tries}`);
            },
            record: row => { trail.push(walkStep(row)); emit({ kind: 'output', stream: 'stdout', text: `body-wrap ${row.step} ${row.outcome}${row.code ? ` ${row.code}` : ''}${!row.why ? '' : ` · ${(row.why ?? '').split('\n').slice(0, 2).join(' ')}`}\n` }); },
          }, (options.wrapPolicy ?? loadWrapPolicy)(), capsule.bodyAbort.signal)).catch((error: unknown) => ({ ok: false, broken: true, way: undefined, why: String(error).slice(0, 300) }));
          // A walk that stopped at the work still hands over what the folder holds, as an end without the walk does.
          cannotCheck = !!walk.broken;
          if (walk.way) { aside = true; ended = { ...ended, state: 'blocked', reason: endWords(goalId, walk.way) }; if (delivered) result = { ...result, state: 'blocked', reason: ended.reason }; }
          if (!delivered || (stale && !walk.ok)) { result = await deliver(walk.way ? ended : handOver()); stale = false; }
          if (walk.ok && six?.rest.length) result = { ...result, reply: `${restWords(six.rest)}\n${result.reply}` };
          walked = `body-wrap: ${[...trail, ...(walk.broken ? [`graph broke (${walk.why}), the loop goes on`] : [])].join(' → ')}\n`;
          // A graph that broke decided nothing: the work is delivered above and the loop below repairs a refused push, as without the graph.
          if (!walk.broken || !canAsk || result.state === 'done' || salvaged) {
            capsule.lastReply = `${walked}${capsule.lastReply ?? result.reply}`;
            return {
              ...result,
              turns: turnNo,
              ...(walk.ok || walk.way ? {} : {
                ...(!walk.broken && (result.state === 'done' || unchecked()) ? { state: 'blocked' as const } : {}),
                reason: `${result.reason} · body-wrap: ${walk.why}`,
              }),
            };
          }
        }
        while (turnNo <= budget && capsule.stopReason === null) {
          const red = pushFeedback(pushDir);
          if (!red?.retry || !ownCheckout(red.checkout)) break;
          if (await askBody(red.checkout, red.message.split('\n').slice(0, -1).join('\n')) !== null) break;
          result = await deliver(handOver());
        }
        if (walked) capsule.lastReply = `${walked}${capsule.lastReply ?? result.reply}`;
        return { ...result, turns: turnNo };
      }).catch((error: unknown): ChildHarnessContinueResult => ({
        state: 'blocked', turns: turnNo, sessionId: null, reply: '', reason: String(error),
      })).then((end) => {
        // CAPSULE-RULES-GATE-BEFORE-PR: the capsule's PR (its own · or the salvage draft) passes the rules step at its head before the
        // capsule hands it over — mechanical reds autofixed and pushed · the rest named on the end. A repair goes to its PR's own lane.
        if (resultRefusal || codeVerb || repair || ship || doneArtifact === 'envelope' || !rulesPolicy || !host.rulesGateOps || !repo) return end;
        const prNo = Number(capsule.outputPr?.split('#').at(-1) ?? (!selfChecked && end.state === 'done' ? prRefInReply(end.reply) ?? 0 : 0));
        if (!Number.isInteger(prNo) || prNo <= 0) return end;
        if (outerChecksOnly && end.state === 'done' && rulesPolicy.testArgv.join('\0') === ['bun', 'test', 'test/rules-contract.test.ts'].join('\0')) {
          const line = 'capsuleRulesGate: left to the outside';
          capsule.out += `${line}\n`;
          emit({ kind: 'output', stream: 'stdout', text: `${line}\n` });
          return endAfterRulesGate(end, { state: 'unmeasured', line });
        }
        // the child's own PR: the capsule checkout that sits on a branch whose remote head is this checkout's head (git only · no gh)
        const target = salvaged ?? prBranchCheckout([...capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), worktree], rulesPolicy.remote, (cwd, args) => host.git(cwd, args));
        if (!target) {
          emit({ kind: 'output', stream: 'stdout', text: `child harness rules-gate unmeasured (#${prNo}): no capsule checkout at a pushed branch head\n` });
          return end;
        }
        const r = capsuleRulesGate({ pr: prNo, branch: target.branch, policy: rulesPolicy, ops: host.rulesGateOps(target.checkout, rulesPolicy) });
        capsule.out += `${r.line}\n`;
        emit({ kind: 'output', stream: 'stdout', text: `child harness ${r.line}\n` });
        const gated = endAfterRulesGate(end, r);
        // The continuation pin must name the head actually pushed by an autofix, not the earlier salvage commit.
        if (r.state === 'fixed' && r.head && /^[a-f0-9]{40}$/i.test(r.head)) {
          return { ...gated, reply: gated.reply.replace(/(CHILD_CLOCK_CONTINUE pr=\d+ head=)[a-f0-9]{40}/i, `$1${r.head}`) };
        }
        return gated;
      }).then((end) => {
        if (resultRefusal) return end;
        // A failed parent push (repair/salvage) also carries the diagnostics after the child exits.
        const feedback = pushFeedback(pushDir)?.message;
        if (feedback) {
          if (repair && feedback.startsWith('repair-diff-refused')) return { ...end, state: 'blocked' as const, reason: feedback, reply: feedback };
          emit({ kind: 'output', stream: 'stderr', text: feedback + '\n' });
          return { ...end, state: 'blocked' as const, reason: repair ? `${end.reason} · ${feedback}` : feedback };
        }
        return end;
      }).then((end) => {
        // CAPSULE-PUSH-CHECK-PROOF: a body has a shell, so it can push with the hook switched off. A branch it pushed counts only when
        // the hook let that commit through; otherwise the parent runs the same check here, and a refusal ends the run with the work kept.
        if (resultRefusal || ship || !repo || !pushDir || end.state !== 'done') return end;
        const checkouts = [...capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), worktree];
        const pushed = prBranchCheckout(checkouts, pushRemote, (cwd, args) => host.git(cwd, args));
        const candidates: { checkout: string; head: string; ref: string; localRef: string; oldHead: string }[] = [];
        if (remoteBefore) {
          const own = new Map<string, { checkout: string; localRef: string }>();
          for (const checkout of checkouts) {
            try {
              for (const head of host.git(checkout, ['reflog', '--format=%H', 'HEAD']).trim().split('\n').filter(Boolean)) own.set(head, { checkout, localRef: 'HEAD' });
              for (const line of host.git(checkout, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads']).trim().split('\n').filter(Boolean)) {
                const [head, localRef] = line.split(' '); if (head && localRef) own.set(head, { checkout, localRef });
              }
            } catch { /* a removed nested checkout cannot supply a head */ }
          }
          try {
            for (const line of host.git(worktree, ['ls-remote', '--heads', pushRemote]).trim().split('\n').filter(Boolean)) {
              const [head, ref] = line.split(/\s+/); const from = head && own.get(head);
              if (head && ref && from && remoteBefore.get(ref) !== head) candidates.push({ ...from, head, ref, oldHead: remoteBefore.get(ref) ?? '0'.repeat(40) });
            }
          } catch { /* fall back to the current pushed checkout */ }
        }
        if (pushed) {
          const head = host.git(pushed.checkout, ['rev-parse', 'HEAD']).trim(), ref = `refs/heads/${pushed.branch}`;
          if (head && !candidates.some(c => c.ref === ref && c.head === head)) candidates.push({ checkout: pushed.checkout, head, ref, localRef: 'HEAD', oldHead: remoteBefore?.get(ref) ?? '0'.repeat(40) });
        }
        let url = ''; try { url = host.git(worktree, ['remote', 'get-url', '--push', pushRemote]).trim(); } catch { /* no configured URL */ }
        for (const { checkout, head, ref, localRef, oldHead } of candidates) {
          if (head === baseSha || pushCheckPassed(pushDir, head)) continue;
          const branch = ref.slice('refs/heads/'.length);
          emit({ kind: 'output', stream: 'stdout', text: `child harness ${branch} was pushed without the push check · checking ${head.slice(0, 12)} now\n` });
          let at = checkout, temporary = '';
          try {
            if (host.git(checkout, ['rev-parse', 'HEAD']).trim() !== head) {
              temporary = join(body.body!.scratchDir, `push-check-${randomUUID()}`);
              host.git(checkout, ['worktree', 'add', '--detach', '-q', temporary, head]); at = temporary;
            }
            checkShipHead(at, pushDir, head, { remote: pushRemote, url, localRef, remoteRef: ref, oldHead });
          } catch (error) {
            const why = pushFeedback(pushDir)?.message ?? String(error).split('\n')[0];
            return { ...end, state: 'blocked' as const, reason: `push check skipped by the body on ${branch} (${head.slice(0, 12)}) and refused when run: ${why}` };
          } finally { if (temporary) try { host.git(checkout, ['worktree', 'remove', '--force', temporary]); } catch { /* retained for inspection */ } }
        }
        return end;
      }).then((end) => {
        // ELAN-ARTIFACT-HANDBACK (12-04 demo run7 aws2: all four departments wrote their envelopes into the harness worktree's artifacts/ ·
        // the PR guard then refused the PR «inventory-unknown» and nothing reached the organ): what the body made is handed back to the
        // body's artifacts dir (the contract's ELANOUS_ELAN_ARTIFACTS) before cleanup — whatever the end; the Elan still judges the end.
        try { handbackArtifacts([worktree, ...nestedWorktrees(worktree)], body.body!.artifactsDir, baseSha, host.git); } catch { /* handback never changes the end */ }
        // HETERO-M1-WORKGRAPH-RUNTIME: the plain body hands its files over BEFORE cleanup (elanous/handoff@1 · sha256 per file) —
        // done → full · goal timeout / budget stop → partial with the reason · a supervisor stop → none
        // PR bodies (including in-process helpers) also leave the common handoff before cleanup.
        // The commit diff is a portable result; an unchanged checkout leaves only the no-change receipt.
        // Never export a result refused by the security gate or a supervisor stop.
        const prHandoff = !hetero && !!repo && doneArtifact === 'pr' && !repair && !resultRefusal && capsule.stopReason === null;
        if (!hetero && !prHandoff) return end;
        if (prHandoff) {
          try {
            const at = salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, salvagePolicy?.remote ?? 'origin', (cwd, args) => host.git(cwd, args));
            host.git(at, ['merge-base', '--is-ancestor', baseSha, 'HEAD']);
            const patch = host.git(at, ['diff', '--binary', baseSha, 'HEAD']);
            fileFleetHandoff(body.body!.artifactsDir, baseSha, host.git(at, ['rev-parse', 'HEAD']).trim(), patch);
          } catch (error) {
            return { ...end, state: 'blocked' as const, reason: `handoff commit diff failed: ${String(error)}` };
          }
        }
        const h = writeBodyHandoff(hetero ?? loadHeteroBodyContract(), { artifactsDir: body.body!.artifactsDir, node: id, endState: end.state, stopReason: capsule.stopReason,
          allowBlocked: prHandoff, exclude: engineSettings.handoffExclude ?? [] });
        emit({ kind: 'output', stream: 'stdout', text: `child harness ${h.line}\n` });
        capsule.handoff = h.reference;
        // Keep the existing PR-body terminal text; its handoff is available through the driver and output event.
        // A missing handoff must still block a done result and explain the refusal.
        return prHandoff && h.reference ? end : judgeBodyEnd(end, h);
      }).then(async (end) => {
        // the capsule's own PR (a salvaged one too) is gated on THIS host before cleanup removes the checkout
        const after = afterPregate;
        if (salvagedPreGated || codeVerb || ship || recovered || end.state !== 'done' || !after || capsule.stopReason !== null || doneArtifact === 'envelope') return end;
        if (outerChecksOnly && !repair && !resultRefusal && (capsule.outputPr || (!selfChecked && prRefInReply(end.reply)))) {
          const line = 'capsulePregateAfterDone: left to the outside';
          capsule.out += `${line}\n`;
          emit({ kind: 'output', stream: 'stdout', text: `${line}\n` });
          return endAfterRulesGate(end, { state: 'unmeasured', line });
        }
        try {
          const pr = capsule.outputPr?.split('#').at(-1) ?? (selfChecked ? null : prRefInReply(end.reply));
          const view = pr && repo ? host.prHead?.(Number(pr), repo) : null;
          const candidates = [worktree, ...capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args))];
          const gateCheckout = view && view.state.toUpperCase() === 'OPEN' && !view.crossRepository
            ? candidates.find((checkout) => {
              try {
                const branch = host.git(checkout, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
                return (branch === view.branch || (salvaged?.checkout === checkout && salvaged.branch === view.branch))
                  && host.git(checkout, ['rev-parse', 'HEAD']).trim() === view.head;
              } catch { return false; }
            }) : undefined;
          if (!gateCheckout || !view || view.head === baseSha) {
            emit({ kind: 'output', stream: 'stderr', text: 'capsule pregate skipped: PR checkout and head could not be verified\n' });
            return end;
          }
          const head = view.head;
          const outcome = await after(gateCheckout, head);
          capsule.out += `${outcome.line}\n`;
          emit({ kind: 'output', stream: 'stdout', text: `${outcome.line}\n` });
        } catch { /* gating never changes the capsule's own end */ }
        return end;
      });
      // After the last thing that commits here (shipping, a repair, an undone try, the rules step) and before any cleanup.
      capsule.ended = capsule.ended.finally(() => checkpointer?.nameLeft());
      capsule.ended = capsule.ended.then((rawEnd) => {
        const receipt = capsule.code?.tests?.receipt
          ? { receipt: capsule.code.tests.receipt, kind: 'code' as const }
          : capsule.handoff?.manifestPath
            ? { receipt: capsule.handoff.manifestPath, kind: 'envelope' as const }
            : rawEnd.graphRunId
              ? { receipt: rawEnd.graphRunId, kind: 'graph' as const }
              : capsule.outputPr
                ? { receipt: capsule.outputPr, kind: 'code' as const }
                : rawEnd.sessionId
                  ? { receipt: rawEnd.sessionId, kind: 'graph' as const }
                  : { receipt: null, kind: 'none' as const };
        const end = attachUnionMemberReceipt(rawEnd, capsule.member, receipt);
        capsule.end = end;
        const reason = capsule.stopReason ?? end.reason;
        const ok = end.state === 'done' && capsule.stopReason === null;
        if (!ok) lifecycle('abort', { reason, detail: end.reply, state: end.state });
        lifecycle('harvest', { ok, reason, state: end.state, turns: end.turns });
        emit({ kind: 'result', ok: end.state === 'done', summary: end.state === 'done' ? end.reply : childHarnessIncompleteSummary(end) });
        return end;
      });
      const giveBack = async (): Promise<void> => { try { await copy?.release(); } catch (error) { debug.log('fleet-child', 'copy-not-given-back', { id, error: String(error) }, { level: 'warn' }); } };
      if (copy) capsule.ended = capsule.ended.then(async (end) => { await giveBack(); return end; });
      try {
        await started;
      } catch (error) {
        await giveBack();
        if (repo) try { host.git(repo, ['worktree', 'remove', '--force', worktree]); } catch { /* reported below */ }
        throw error instanceof Error ? error : new Error(String(error));
      }
      capsules.set(id, capsule);
      return { ref: id, registryId, adopt: false };
    },

    async collect(id, policy) {
      const c = capsules.get(id);
      if (!c) throw new Error(`child harness ${id} is not in this process`);
      const tail = screenTail(c.out, policy.collectTailLines);
      if (!c.end) {
        const now = (options.now ?? (() => new Date()))().getTime();
        const clock = c.phaseClock;
        if (!clock || !c.current || now - clock.launchedAt <= clock.measureAfterMs) return { tail };
        clock.runId ??= findCapsuleRun(c.workdir.stateRoot, id, clock.launchedAt)?.runId;
        const phaseTimings = clock.runId && readCapsulePhaseTimings(c.workdir.stateRoot, clock.graphId, clock.runId, clock.launchedAt, now);
        return phaseTimings ? { tail, phaseTimings } : { tail };
      }
      return { tail, result: { ok: c.end.state === 'done', summary: c.end.state === 'done' ? c.end.reply : childHarnessIncompleteSummary(c.end), reply: c.reportReply ? c.end.reply : c.lastReply ?? c.end.reply, sessionId: c.end.sessionId, ...(c.brains ? { brains: c.brains } : {}), ...(c.outputPr ? { outputPr: c.outputPr } : {}), ...(c.end.graphRunId ? { graphRunId: c.end.graphRunId } : {}), ...(c.end.stageTimings ? { stageTimings: c.end.stageTimings } : {}), ...(c.code ? { code: c.code } : {}), ...(c.pid ? { pid: c.pid } : {}), ...(c.member ? { member: c.member } : {}), ...(c.end.memberReceipt ? { memberReceipt: c.end.memberReceipt } : {}) } };
    },

    async stop(id, reason) {
      const c = capsules.get(id);
      if (!c) throw new Error(`child harness ${id} is not in this process`);
      if (c.end) return `child harness ${id} already ended`;
      c.stopReason = reason;
      c.bodyAbort.abort(reason);
      // Capture the dirty checkout before salvage commits it. This is observation only; a failed stat does not delay termination.
      let diffStat: string | null = null;
      if (isGoalTimeoutStop(reason) && c.repo) {
        try {
          const at = salvageCheckout(c.worktree, capsuleCheckouts(c.worktree, (cwd, args) => host.git(cwd, args)), c.baseSha,
            (options.salvagePushPolicy ?? loadSalvagePushPolicy(workerFleetPolicyPath())).remote, (cwd, args) => host.git(cwd, args));
          const untracked = host.git(at, ['ls-files', '--others', '--exclude-standard']).trim().split('\n').filter(Boolean)
            .map((path) => `${path} | ${statSync(join(at, path)).size} bytes`).join('\n');
          diffStat = [host.git(at, ['diff', '--stat', 'HEAD']).trim(), untracked]
            .filter(Boolean).join(' · ') || null;
        } catch { /* the terminal row still records that the diff stat was unmeasured */ }
      }
      const child = c.current;
      if (child) {
        if (child.pid) {
          try {
            const rss = host.rssBytes(child.pid);
            if (rss !== null) c.peakRssBytes = Math.max(c.peakRssBytes ?? 0, rss);
          } catch { /* fail-soft */ }
        }
        // FLEET-BATCH-STOP-ORPHAN-CHILD: the one kill door (WORKER-UNIFY §2-3) — SIGTERM the group ⊕ its snapshot descendants,
        // SIGKILL the survivors after the graphs/policies/process-terminate.yaml grace (a child that ignores SIGTERM no longer outlives stop).
        await (c.treeStop ??= stopChildHarnessProcess(child, options.stopGraceMs));
      }
      await c.ended;
      let ledgerFailure: string | null = null;
      if (isGoalTimeoutStop(reason)) {
        try {
          const facts = findCapsuleRun(c.workdir.stateRoot, id, 0);
          if (!facts) ledgerFailure = 'run id absent';
          else {
            const dir = runLedgerDir(c.workdir.stateRoot);
            const rows = loadRunLedger(facts.runId, dir) ?? [];
            if (!rows.some((row) => row.event === 'terminal')) {
              const phase = [...rows].reverse().find((row) => row.event === 'node-enter' || row.event === 'pipeline-node-entry');
              const round = [...rows].reverse().find((row) => typeof row.data.round === 'number');
              appendRunLedgerEntry({ runId: facts.runId, event: 'terminal', data: {
                terminal: 'failed', ok: false, reason: 'wallclock-cap', detail: reason,
                phase: phase?.data.node ?? phase?.data.phase ?? null,
                round: round?.data.round ?? null, diffStat,
                reference: c.outputPr ?? null,
              } }, dir);
            }
          }
        } catch (error) { ledgerFailure = error instanceof Error ? error.message : String(error); }
      }
      return `child harness ${id} stopped: ${reason}${ledgerFailure ? ` · terminal ledger failed: ${ledgerFailure}` : ''}`;
    },

    async cleanup(id) {
      const c = capsules.get(id);
      if (!c) throw new Error(`child harness ${id} is not in this process`);
      await c.ended;
      // Keep the failed salvage checkout and its capsule available for a manual retry.
      if (c.timeoutSalvageFailure) return { salvaged: [], removed: [], left: [c.timeoutSalvageFailure] };
      // a plain body has nothing to salvage or remove: its work dir and artifacts are the run's own record under the universe
      if (c.plain || !existsSync(c.worktree)) return { salvaged: [], removed: [], left: [] };
      const cleanup = salvageAndRemoveCapsuleWorktree({
        repo: c.repo!, worktree: c.worktree, salvageDir: c.salvageDir, baseSha: c.baseSha, workdir: c.workdir,
        ended: c.end?.state === 'done' ? 'done' : c.stopReason !== null ? 'stopped' : 'failed',
        endState: c.end?.state, endReason: c.end?.reason,
      }, (cwd, args) => host.git(cwd, args), options.now ?? (() => new Date()));
      if (!cleanup.left.length) {
        try { (await import('./capsule-workspace-store.js')).finishWorkspace(c.worktree, !!cleanup.kept?.length, c.workdir.cleanup.autopsyMaxAgeH * 3600000, c.workdir.stateRoot, (options.now ?? (() => new Date()))().getTime(), join(c.salvageDir, 'autopsy.json')); }
        catch (error) { debug.log('fleet-child', 'workspace-finish-failed', { worktree: c.worktree, error: String(error) }); }
      }
      return cleanup;
    },

    folder: id => capsules.get(id)?.worktree,

    scratchGib(id) { return scratchBodyGib(capsules.get(id)?.worktree); },

    async rss(id) {
      const c = capsules.get(id);
      return c?.current?.pid && !c.end ? host.rssBytes(c.current.pid) : null;
    },

    async rssParts(id) {
      const c = capsules.get(id);
      return c?.current?.pid && !c.end ? host.treeRss?.(c.current.pid) ?? null : null;
    },

    handoff(id) {
      return capsules.get(id)?.handoff ?? null;
    },

    end(id) {
      return capsules.get(id)?.end ?? null;
    },
  };
}

function boundedImplementDetail(detail: string): string {
  // Redact before cutting, so the limit cannot expose a partial secret.
  const policyPath = join(policiesDir(), 'fleet-conductor.yaml');
  const policy = parseYaml(readFileSync(policyPath, 'utf8')) as { autopsy?: { no_change_answer_max_chars?: unknown } };
  const max = policy.autopsy?.no_change_answer_max_chars;
  if (typeof max !== 'number' || !Number.isSafeInteger(max) || max <= 0) throw new Error('autopsy.no_change_answer_max_chars must be a positive integer');
  return [...redactSecretText(detail)].slice(0, max).join('').trim();
}

export function withImplementAbort(result: ChildHarnessContinueResult, detail: string | null, goalId: string): ChildHarnessContinueResult {
  const abort = detail?.match(/implement-abort=([a-z-]+)/u)?.[0];
  if (!abort) return result;
  const answer = abort === 'implement-abort=no-diff' && detail ? boundedImplementDetail(detail) : '';
  // Keep graph diagnostics visible even when the no-change receipt suppresses graph metadata.
  const budgetDetail = abort === 'implement-abort=tool-budget-no-change' && detail?.trim() !== abort
    ? boundedImplementDetail(detail!).replace(/\s+/gu, ' ').trim()
    : '';
  return { ...result, reason: `${abort} · ${result.reason}`, reply: `${result.reply}${answer ? `\n${answer}` : ''}${budgetDetail ? `\nImplementation detail: ${budgetDetail}` : ''}\nCHILD_RESULT ${goalId} pr=none ${abort}` };
}
