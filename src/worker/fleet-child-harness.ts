import { scratchBodyGib } from '../resource-ledger/body-usage.js';
import { logWorkLimits } from './work-limits.js';
import { CHILD_CHECKPOINT_ENV, checkpointPolicy, readChildCheckpoint } from './child-harness-checkpoint.js';
import { CODE_INSTRUCTION, fileCodeDeliverable, pushCodeDeliverable } from './code-deliverable.js';
import { debug } from '../debug/log.js';
// CAPSULE-LADDER-RAM-PER-RESULT · ladder step ③ — a child harness: ONE process in its OWN worktree as a fleet worker.
// Workspace = shared read-only base (the repo's object store — nothing is copied) + this capsule's write layer (a
// detached git worktree). The capsule's end is its cleanup (WORKER-UNIFY §18-3): commits after its base sha are saved as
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
import { bodyWrapLive, loadWrapPolicy, markFolder, restoreFolder, runBodyWrap, type FolderMark } from './body-wrap.js';
import { installCapsulePush, pushFeedback, checkShipHead, guardSubagentResult, pushCheckPassed } from './capsule-pre-push.js';
import { exportedBranches, remoteFrom, securityResultRefusal } from './capsule-security-result.js';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { processTreeRssBytes } from '../platform/process-tree-probe.js';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { HARNESS_POLICY_ENV } from '../self-implement/harness-policy.js';
import { appendRunLedgerEntry, loadRunLedger, runLedgerDir } from '../self-implement/run-ledger.js';
import { classifyPodDiedCause, handlePodDiedByCause, recordPodDiedStop } from '../self-implement/pod-died-cause.js';
import { RUN_STOP_EVENT } from '../self-implement/run-stop.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { startChildHarnessProcess, stopChildHarnessProcess } from './child-harness-process.js';
import {
  endAfterSalvage, isGoalTimeoutStop, loadSalvagePushPolicy, needsSalvagePush, salvageCheckout, salvagePush, type SalvagePushPolicy,
} from './capsule-salvage-push.js';
import { endAfterShip, isShipMode, loadShipToHqPolicy, shipLocal, type ShipToHqPolicy } from './capsule-ship-to-hq.js';
import { liveCapsuleSnapshot, loadSpotCheckpointPolicy, pollInterruption, spotCheckpointPolicyPath, startCapsuleCheckpointer, type InterruptionNotice, type SpotCheckpointPolicy } from './spot-checkpoint.js';
import { capsuleRulesGate, endAfterRulesGate, liveRulesGateOps, loadRulesGatePolicy, type RulesGateOps, type RulesGatePolicy } from './capsule-rules-gate.js';
import {
  endAfterRepair, fillRepairRuntimeArgv, loadRepairTargetPolicy, repairCommitMessage, repairNote, repairPushBack, repairPushStage, repairTargetOf,
  type RepairPrHead, type RepairTarget, type RepairTargetPolicy,
} from './capsule-repair-target.js';
import {
  CHILD_HARNESS_END_INSTRUCTION,
  childHarnessArgv,
  childHarnessEndLine,
  childResultWithoutPr,
  childHarnessContinueCap,
  continueChildHarness,
  loadChildHarnessContinueSettings,
  parseChildHarnessBudget,
  type ChildHarnessContinueResult,
  type ChildHarnessContinueSettings,
} from './child-harness-continue.js';
import {
  childHarnessEngineFor, fillGraphRuntimeArgv, graphNodeKinds, graphTerminalStatus, judgeGraphRunEnd, loadChildHarnessEngineSettings,
  doneArtifactGap, nodeKindDistribution, nodeKindLine, parseGraphRunEnd, prRefInReply, readCapsulePhaseTimings, readGraphRunFailure, readGraphRunPath, requireDoneArtifact,
  findCapsuleRun, latestGraphWalk, withLedgerFacts,
  type ChildHarnessEngine, type ChildHarnessEngineSettings,
} from './child-harness-graph.js';
import { fillRuntimeArgv, workerFleetPolicyPath, type FleetDriver, type FleetDriverPolicy } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';
import { capsulePregateAfterDone, type CapsulePregateOutcome } from './capsule-pregate.js';
import { screenTail } from './fleet-hand.js';
import { readArtifactEnvelopes } from '../kit/elan-organ/artifact.js';
import { loadHeteroBodyContract, parseHandoffReference, type HeteroBodyContract, type HandoffReference } from '../kit/hetero-body/contract.js';
import { fillWorkGraphArgv, judgeBodyEnd, parseWorkGraphRunEnd, pickWorkGraph, verbUnitInput, workGraphId, workGraphInput, writeBodyHandoff, writeVerbUnitReceipt, type VerbUnitPick } from './child-work-graph.js';
import {
  elanWorkdirBody, elanWorkdirRefusalLine, loadElanWorkdirPolicy, materializeElanWorkdir,
  resolveCurrentElanWorkdir, validateElanWorkdirContract, withContractEln,
  type ElanWorkdirContract, type ElanWorkdirPolicy,
} from './workdir-contract.js';

import { withCapsuleBase, capsuleCheckouts, handbackArtifacts, nestedWorktrees, prBranchCheckout, salvageAndRemoveCapsuleWorktree } from './fleet-child-harness-worktree.js';
import { requireLiveCapsuleBrain, rideBrain } from './fleet-capsule-brain.js';

export { capsuleCheckouts, handbackArtifacts, nestedWorktrees, prBranchCheckout } from './fleet-child-harness-worktree.js';

/** The git and process operations the driver needs — production: real git / ps; a test universe may wrap them. */
export interface ChildHarnessHost {
  git(cwd: string, args: readonly string[], timeoutMs?: number): string;
  /** `env` is the child's COMPLETE env (the workdir contract's sanitized env ⊕ the harness policy line) — never merged with this process's. */
  start(argv: readonly string[], cwd: string, env: Readonly<Record<string, string>>): ChildProcess;
  rssBytes(pid: number): number | null;
  /** CHILD-HARNESS-DONE-NEEDS-ARTIFACT: does PR `ref` (number) exist for `repo`? true · false · null (cannot check). Optional —
   *  a host without it cannot verify (null). */
  prExists?(ref: string, repo: string): boolean | null;
  /** CHILD-HARNESS-SALVAGE-PUSH: open a DRAFT PR from `head` (already pushed) — the PR URL, or throws. Optional — a host without
   *  it never salvage-pushes (the patches are saved as before). */
  openDraftPr?(cwd: string, pr: { readonly head: string; readonly base: string; readonly title: string; readonly body: string }): string;
  /** CHILD-HARNESS-REPAIR-ON-PR-BRANCH: the PR a repair goal names — its branch · head · state (null = cannot read). Optional —
   *  a host without it refuses a repair goal at spawn (never guesses the branch). */
  prHead?(pr: number, repo: string): RepairPrHead | null;
  /** CAPSULE-RULES-GATE-BEFORE-PR: the rules step's operations in checkout `cwd`. Optional — a host without it never runs the gate. */
  rulesGateOps?(cwd: string, policy: RulesGatePolicy): RulesGateOps;
}

export const realChildHarnessHost: ChildHarnessHost = {
  // A new worktree writes 20,000 files: eight checkout workers take a third of the time of one.
  git: (cwd, args, timeoutMs) => execFileSync('git', ['-C', cwd, ...(args[0] === 'worktree' && args[1] === 'add' ? ['-c', 'checkout.workers=8'] : []), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, env: process.env }),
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
    const r = runGhCliWithResult(['pr', 'create', '--draft', '--head', pr.head, '--base', pr.base, '--title', pr.title, '--body', pr.body], { cwd, timeoutMs: 60_000 });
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
  rulesGateOps: liveRulesGateOps,
  rssBytes(pid) {
    try {
      return processTreeRssBytes(pid, execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' }));
    } catch { return null; }
  },
};

interface Capsule {
  readonly id: string;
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
  bodyAbort: AbortController;
  phaseClock: { graphId: string; launchedAt: number; measureAfterMs: number; runId?: string } | null;
  /** The loop's end — set once, after the last turn's process exited. */
  end: ChildHarnessContinueResult | null;
  code?: import('./code-deliverable.js').CodeDeliverable;
  pid?: number;
  outputPr: string | null;
  /** The last answer of a body asked to repair a refused push. */
  lastReply?: string;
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
  const reply = verdictLine ?? (bareVerdict ? `verdict=${bareVerdict[1]} · ${first}` : lines.at(-1) ?? '');
  return `incomplete ${end.state} · ${end.reason} · turns ${end.turns} · session ${end.sessionId ?? 'none'}${reply ? ` · last reply: ${reply}` : ''}`;
}

/** The child-harness driver also answers its structured end (`{state, turns, reason, sessionId, reply}`) once it ended. */
export interface ChildHarnessFleetDriver extends FleetDriver {
  end(ref: string): ChildHarnessContinueResult | null;
  handoff(ref: string): HandoffReference | null;
}

export interface CapsuleBodyInput {
  readonly overlay?: { view: import('./capsule-workspace-view.js').CapsuleView; recordMount: (path: string, active?: boolean) => void };
  readonly goal: string;
  readonly workdir: ElanWorkdirContract;
  readonly cwd: string;
  readonly signal: AbortSignal;
  /** What the delivery still lacks after the body ended its turn, or null when it is complete. */
  readonly unfinished?: (reply: string) => string | null | Promise<string | null>;
  /** How many more times the same session may be asked to finish. */
  readonly continues?: number;
  /** The parent's push was refused: ask this finished session to repair the checkout instead of starting a new one. */
  readonly repair?: { readonly sessionId: string; readonly feedback: string };
}

export interface ChildHarnessDriverOptions {
  /** An in-process body shares the capsule workspace and delivery lifecycle. It must settle after abort. */
  readonly runBody?: (input: CapsuleBodyInput) => Promise<ChildHarnessContinueResult>;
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
  readonly security4PolicyPath?: string;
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
export function splitShardGap(shards: readonly string[], reply: string, outputPr: string | null, repo: string, host: Pick<ChildHarnessHost, 'git' | 'prHead'>): string | null {
  const prNo = Number(outputPr?.split('#').at(-1) ?? prRefInReply(reply) ?? 0);
  let head: string | null = null;
  try { head = prNo > 0 && host.prHead ? host.prHead(prNo, repo)?.head ?? null : null; } catch { head = null; }
  if (!head) {
    const claimed = reply.match(/\bsha\s+([0-9a-f]{7,40})\b/i)?.[1]?.toLowerCase() ?? null;
    if (!claimed || prNo <= 0) return `split child PR head unconfirmed (no PR read · no PR ref to check a reply sha against) — proof shards unverified: ${shards.join(', ')}`;
    let ref = '';
    try { ref = host.git(repo, ['ls-remote', 'origin', `refs/pull/${prNo}/head`]).trim().split(/\s+/)[0]?.toLowerCase() ?? ''; } catch { ref = ''; }
    if (!/^[0-9a-f]{40}$/.test(ref)) return `split child PR #${prNo} head unconfirmed (no PR read · refs/pull/${prNo}/head unreadable) — proof shards unverified: ${shards.join(', ')}`;
    if (!ref.startsWith(claimed)) return `split child reply sha ${claimed.slice(0, 12)} is not the PR #${prNo} head ${ref.slice(0, 12)} — proof shards unverified: ${shards.join(', ')}`;
    head = ref;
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
  const capsules = new Map<string, Capsule>();

  return {
    id: 'child-harness',

    async spawn(input, policy: FleetDriverPolicy, emit, fleetPolicy, onPid) {
      const params = input.params ?? {};
      const paramRepo = typeof params.repo === 'string' && isAbsolute(params.repo) ? params.repo : null;
      if (!input.goal) throw new Error('a child harness needs a goal');
      if (!policy.workspaceDir || !policy.salvageDir) throw new Error('worker-fleet policy: child-harness workspace_dir and salvage_dir are required');
      // ── the workdir contract: the parent's run contract (params.workdir) or this process's, resolved once here ──
      const wpolicy = options.workdirPolicy ?? loadElanWorkdirPolicy();
      const given = params.workdir as ElanWorkdirContract | undefined;
      const universeEnv = options.env ?? process.env;
      // A patched test/sim universe is materialized by its launcher; its private HEAD is not fetchable.
      const dispatchedHead = universeEnv.ELANOUS_UNIVERSE_PATCH_HASH ? undefined : universeEnv.ELANOUS_UNIVERSE_HEAD_SHA;
      const baseRef = typeof params.base === 'string' && params.base ? params.base : dispatchedHead || 'HEAD';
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
      const engineSettings = options.engineSettings ?? loadChildHarnessEngineSettings(policyPath);
      // ELAN-DOCUMENT-BODY: the generic body selector — the Elan's declared deliverable kind picks its body runtime from the policy
      // (a document/data/media Elan grows a document body: no PR, no GitHub). An undeclared kind is refused, never guessed.
      const kind = typeof params.deliverable === 'string' ? params.deliverable : null;
      const codeVerb = !!params.verb && !!kind && engineSettings.deliverableRuntime[kind] !== undefined
        && (engineSettings.doneArtifact.runtime[engineSettings.deliverableRuntime[kind]!] ?? engineSettings.doneArtifact.agent) !== 'envelope';
      if (codeVerb && params.repairPr) throw new Error('A CODE verb returns a branch, not a PR repair');
      const selected = codeVerb ? engineSettings.codeVerbRuntime : kind ? engineSettings.deliverableRuntime[kind] : undefined;
      if (kind && !selected && typeof params.runtime !== 'string') throw new Error(`deliverable kind ${kind} has no body runtime (graphs/policies/worker-fleet.yaml drivers.child-harness.deliverable_runtime: ${Object.keys(engineSettings.deliverableRuntime).join(' · ') || 'empty'})`);
      // CHILD-HARNESS-REPAIR-ON-PR-BRANCH: a goal that names the open PR it repairs runs the declared repair runtime, on that PR's head
      const repairPr = typeof params.repairPr === 'number' && Number.isSafeInteger(params.repairPr) && params.repairPr > 0 ? params.repairPr : null;
      const repairPolicy = repairPr !== null ? (options.repairTargetPolicy ?? loadRepairTargetPolicy(policyPath)) : null;
      const asked = repairPolicy ? repairPolicy.runtime : typeof params.runtime === 'string' ? params.runtime : selected ?? policy.defaultRuntime;
      const launchEnv = options.env ?? process.env;
      const shipPolicy = options.shipToHqPolicy !== undefined ? options.shipToHqPolicy : loadShipToHqPolicy(policyPath);
      const ship = !codeVerb && isShipMode(shipPolicy, launchEnv) && (repairPolicy || asked === shipPolicy!.from) ? shipPolicy : null;
      const bundled = ship && repairPolicy ? launchEnv.ELANOUS_REPAIR_HEAD : undefined;
      if (ship && repairPolicy && !bundled) throw new Error('missing HQ repair bundle head');
      const runtime = ship && !repairPolicy ? ship.runtime : asked;
      const argv = runtime ? policy.runtimes[runtime] : undefined;
      if (!argv || argv.length === 0) throw new Error(`no child-harness runtime ${runtime ?? '(none)'}`);
      const doneArtifact = codeVerb ? null : engineSettings.doneArtifact.runtime[runtime!] ?? engineSettings.doneArtifact.agent;
      const engine = childHarnessEngineFor(engineSettings, runtime!);
      const codeRoot = dirname(dirname(dirname(policyPath)));
      // HETERO-M1-WORKGRAPH-RUNTIME: a plain body reads the hetero-body contract (handoff · salvage) · the contract's runtime walks the
      // completion's work graph (params.completion wins over the deliverable kind · a missing file → the completion's default composition)
      const hetero = codeVerb || doneArtifact === 'envelope' ? (options.heteroContract ?? loadHeteroBodyContract()) : null;
      let workGraph: string | null = null;
      let verbUnit: VerbUnitPick | null = null;
      const verbParam = typeof params.verb === 'string' && params.verb ? params.verb : null;
      if (verbParam && !codeVerb && !(hetero && runtime === hetero.workGraph.runtime)) throw new Error(`verb ${verbParam} needs the plain work-graph runtime, not ${runtime}`);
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
      const { cap, bound } = settings ? childHarnessContinueCap(settings, parseChildHarnessBudget(input.budget)) : { cap: 0, bound: 'graph engine — one run to a terminal' };
      const id = randomUUID().slice(0, 12);
      // ELAN-BODY-NO-GIT-WORKDIR (12-04 installed build aws2: every KD and research-brief body was refused «run inside a git checkout»
      // in a plain folder): a body whose «done» is an envelope (document · data · media) works in its own contract dir — no repo, no
      // worktree, no git call. Only a PR body (code) checks out a worktree of the repo.
      const plain = doneArtifact === 'envelope' && !options.runBody;
      if (repairPolicy && plain) throw new Error(`repair runtime ${runtime} is a document body — a PR repair needs a checkout`);
      const body = elanWorkdirBody(run, id, plain ? { worktree: false } : {});
      const verdict = validateElanWorkdirContract(body, {
        scope: plain ? 'plain' : 'body', policy: wpolicy, exists: existsSync,
        liveWorktrees: [...capsules.values()].filter((c) => !c.end).map((c) => c.worktree),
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
        const view = bundled ? null : host.prHead?.(repairPr, repo);
        comparison = bundled ? launchEnv.ELANOUS_REPAIR_BASE : view?.base;
        const t = repairTargetOf(repairPr, bundled
          ? { branch: `capsule-base/${bundled}`, head: bundled, state: 'OPEN', crossRepository: false }
          : view ?? null);
        if ('refused' in t) throw new Error(t.refused);
        if (bundled) {
          if (host.git(repo, ['rev-parse', '--verify', `refs/heads/${t.target.branch}`]).trim() !== bundled) throw new Error('HQ bundle head mismatch');
        }
        const pinnedMain = dispatchedHead || comparison;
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
      const goalText = codeVerb ? `${brief}\n\nVerb: ${verbParam}\nContext: ${JSON.stringify(params.context ?? {})}\nPrior: ${JSON.stringify(params.prior ?? {})}\n${CODE_INSTRUCTION}` : bundled ? `Repair PR #${repairPr} at ${bundled}. Run focused tests and commit here. No GitHub access. Never run gh or push. HQ delivers the repair.\n\n${brief}`
        : repair && repairPolicy ? `${repairNote(repairPolicy, repair)}\n\n${brief}` : brief;
      const phaseCutAfterMs = typeof params.phaseCutAfterMs === 'number' && Number.isFinite(params.phaseCutAfterMs)
        && params.phaseCutAfterMs > 0 ? params.phaseCutAfterMs : null;
      const nowMs = (options.now ?? (() => new Date()))().getTime();
      materializeElanWorkdir(body);
      if (plain) mkdirSync(worktree, { recursive: true });
      // agent: {goal} stays a slot every turn fills (the continue loop adds --session from the second turn on) · graph: the goal is
      // a file in the body's scratch dir ({goal_file}) · `eln` = the contract's eln
      let template: string[];
      let env: Record<string, string>;
      if (engine === 'graph') {
        const goalPath = join(body.body!.scratchDir, engineSettings.goalFile);
        if (repairPolicy && !recovered) writeFileSync(join(body.body!.scratchDir, 'repair-gate.json'),
          JSON.stringify({ base: comparison, capMs: repairPolicy.focusedTestMs }));
        writeFileSync(goalPath, `${goalText}\n`);
        const handoffIn = typeof params.handoffIn === 'string' && params.handoffIn ? params.handoffIn : null;
        template = withContractEln(body, workGraph
          ? fillWorkGraphArgv(argv, isAbsolute(workGraph) ? workGraph : join(codeRoot, workGraph),
            ((all) => (verbUnit ? verbUnitInput(all, verbUnit.inputs) : all))(
              workGraphInput(goalText, { workdir: worktree, artifacts: body.body!.artifactsDir, goalFile: goalPath, handoffIn, handoffRef: parseHandoffReference(params.handoffRef), context: params.context, prior: params.prior })))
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
        env = { ...body.env, ...modelEnv, [HARNESS_POLICY_ENV]: parentPolicy ? `${parentPolicy}\n\n${CHILD_HARNESS_END_INSTRUCTION}` : CHILD_HARNESS_END_INSTRUCTION };
      }
      // LAUNCH-ON-LIVE-SUPPLY (CAPSULE-CHILD-BRAIN-LEASE): the batch's brain receipt — the child rides the brain that answered the
      // one-tool ping (only the two brain names the workdir allowlist keeps · never a credential)
      const brainEnv = params.brainEnv && typeof params.brainEnv === 'object' ? params.brainEnv as Record<string, unknown> : null;
      if (brainEnv) rideBrain(env, brainEnv);
      requireLiveCapsuleBrain(env);
      logWorkLimits(`child-harness:${id}`, env, launchEnv);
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
      if (repo && dispatchedHead && !repair) withCapsuleBase(repo, baseRef, null, host.git, () => {});
      const baseSha = repo ? host.git(repo, ['rev-parse', '--verify', `${repair ? repair.head : baseRef}^{commit}`]).trim() : '';
      const parked = !repair && /^park\/[A-Za-z0-9._-]+\/[a-f0-9]{12}$/.test(baseRef);
      const main = repo && repair ? comparison! : null;
      const branch = typeof params.branch === 'string' ? params.branch : null;
      if (branch && (repair || parked || !repo)) throw new Error('A unit branch requires a fresh CODE worktree');
      if (repo && branch) host.git(repo, ['check-ref-format', '--branch', branch]);
      if (repo) {
        const add = () => host.git(repo, ['worktree', 'add', ...(branch ? ['-b', branch] : parked ? [] : ['--detach']), '-q', worktree, parked ? baseRef : main ?? baseSha]);
        if (dispatchedHead || repair) withCapsuleBase(repo, main ?? baseSha, repair?.head ?? null, host.git, add);
        else add();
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
      if (repo) {
        try {
          if (options.runBody) try { mainUrl = remoteFrom(repo, host.git(repo, ['remote', 'get-url', 'origin']).trim()); } catch { /* no remote: every change since the start counts */ }
          if (repair) {
            host.git(worktree, ['-c', 'user.name=elanous-capsule', '-c', 'user.email=capsule@elanous.invalid', 'merge', '-q', '--no-edit', recovered ?? repair.head]);
            const merged = host.git(worktree, ['rev-parse', 'HEAD']).trim();
            template = fillRepairRuntimeArgv(template, { ...repair, branch: bundled && merged === repair.head ? repair.branch : merged });
          }
          pushDir = installCapsulePush(worktree, join(body.salvageRoot!, id));
          if (pushDir && options.runBody) guardSubagentResult(pushDir, comparison ?? baseSha, options.security4PolicyPath, mainUrl);
          if (pushDir && codeVerb) writeFileSync(join(pushDir, 'code-deliverable'), baseSha);
          if (pushDir && repair) {
            writeFileSync(join(pushDir, 'repair-head'), repair.head);
            writeFileSync(join(pushDir, 'repair-base'), comparison!);
          }
        } catch (error) {
          host.git(repo, ['worktree', 'remove', '--force', worktree]);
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
        } catch (error) {
          if (repo) try { host.git(repo, ['worktree', 'remove', '--force', worktree]); } catch { /* preserve the original refusal */ }
          throw error;
        }
      }
      // SPOT-WORK-CHECKPOINT-TO-HQ: a ship-mode capsule names its in-flight work as a local ref every capsule.every_min and at once on
      // the interruption notice — HQ pulls it (no push · no credential here). Off when the policy is missing (named on one line).
      // Every other code capsule does the same: a union member or a pushing capsule loses its folder with the host just as well.
      let checkpointer: { stop(done?: boolean, keep?: boolean): void } | null = null;
      if (repo && !plain) {
        let ck: SpotCheckpointPolicy | null = null;
        try { ck = options.spotCheckpointPolicy !== undefined ? options.spotCheckpointPolicy : loadSpotCheckpointPolicy(spotCheckpointPolicyPath(codeRoot)); }
        catch (error) { emit({ kind: 'output', stream: 'stdout', text: `child harness checkpoint off: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}\n` }); }
        if (ck) {
          const policyCk = ck;
          const goalIdCk = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
          const snap = liveCapsuleSnapshot({ goalId: goalIdCk, baseSha, refPrefix: policyCk.capsule.refPrefix,
            checkout: () => salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, 'origin', (cwd, args) => host.git(cwd, args)) });
          const loop = startCapsuleCheckpointer({ policy: policyCk.capsule, snapshot: (reason, force) => {
            const saved = snap.snapshot(reason, force);
            if (force && saved.head) void this.stop(id, 'infra_interrupted').catch(error => emit({ kind: 'output', stream: 'stderr', text: String(error) }));
            return saved;
          },
            poll: options.interruptionPoll ?? (() => pollInterruption(policyCk.capsule.interruption)),
            emit: (line) => emit({ kind: 'output', stream: 'stdout', text: `child harness ${line}\n` }) });
          checkpointer = { stop: (done, keep) => {
            loop.stop();
            // The interval save can be minutes old: an unfinished capsule saves its last files before the next body takes over.
            if (!done && (!ship || keep)) try { emit({ kind: 'output', stream: 'stdout', text: `child harness ${snap.snapshot('ended unfinished', false).line}\n` }); }
              catch (error) { emit({ kind: 'output', stream: 'stdout', text: `child harness checkpoint failed: ${String(error).slice(0, 200)}\n` }); }
            snap.dispose();
            // The result is on its branch or PR; only an unfinished capsule leaves a checkpoint to resume from.
            if (done && !ship) try { host.git(repo, ['update-ref', '-d', `${policyCk.capsule.refPrefix}${goalIdCk}`]); }
              catch (error) { debug.log('fleet-child', 'checkpoint-drop-failed', { goal: goalIdCk, error: String(error) }); }
          } };
        }
      }

      let firstStart!: { resolve: () => void; reject: (error: Error) => void };
      const started = new Promise<void>((resolve, reject) => { firstStart = { resolve, reject }; });
      let turnNo = 0;
      const capsule = {
        id, repo, worktree, plain, salvageDir: plain ? join(dirname(worktree), 'salvage') : join(body.salvageRoot!, id), baseSha,
        workdir: { ...body, base: { ref: repair ? bundled ? repair.branch : `${repairPolicy!.remote}/${repair.branch}` : baseRef, sha: baseSha || null } },
        current: null, out: '', engine, stopReason: null, bodyAbort: new AbortController(),
        phaseClock: engine === 'graph' && !workGraph && phaseCutAfterMs !== null ? { graphId, launchedAt: nowMs, measureAfterMs: phaseCutAfterMs } : null, end: null, outputPr: null, timeoutSalvageFailure: null, handoff: null, peakRssBytes: null,
      } as Omit<Capsule, 'ended'> as Capsule;
      const runTurn = async (turnArgv: readonly string[], cwd = worktree): Promise<{ out: string; exitCode: number | null; exitSignal: NodeJS.Signals | null }> => {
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
          if (child.pid) onPid?.(child.pid);
          if (turnNo === 1) firstStart.resolve();
        });
        let out = '';
        child.stdout?.on('data', (d: Buffer) => { out += d.toString(); capsule.out += d.toString(); });
        child.stderr?.on('data', (d: Buffer) => { emit({ kind: 'output', stream: 'stderr', text: d.toString() }); });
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
        return { out, exitCode: exit.exitCode, exitSignal: exit.exitSignal };
      };
      const runGraphOnce = async (): Promise<ChildHarnessContinueResult> => {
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
        } catch { /* observation never changes the end */ }
        // the node-kind distribution of THIS run, read from its runGraph ledger in the contract's state root (fail-soft: omitted)
        let kinds: string | null = null;
        try {
          const path = end.graphRunId ? readGraphRunPath(body.stateRoot, graphId, end.graphRunId) : null;
          if (path) kinds = nodeKindLine(nodeKindDistribution(path, nodeKinds!));
          const last = path?.at(-1);
          if (end.stage === null && last && terminals![last]) end = { ...end, stage: last };
          if ((end.stage === 'error' || end.stage === 'aborted' || end.stage === 'timed-out') && end.graphRunId) {
            const failure = readGraphRunFailure(body.stateRoot, graphId, end.graphRunId, nodeKinds!);
            if (failure) end = { ...end, detail: failure };
          }
        } catch { /* observation never changes the end */ }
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
        let rawJudged = judgeGraphRunEnd(end, ran.exitCode, terminals!, capsule.stopReason, kinds);
        if (workGraph && existsSync(env[CHILD_CHECKPOINT_ENV]!)) {
          const { resumeCount, lostMinutes } = readChildCheckpoint(env[CHILD_CHECKPOINT_ENV]!);
          rawJudged = { ...rawJudged, resumeCount, lostMinutes,
            reason: `${rawJudged.reason} · resumes ${resumeCount} · lost-minutes <= ${lostMinutes.toFixed(3)}` };
        }
        // CHILD-HARNESS-VERB-UNITS: a done verb unit files its ledger answer as the body's envelope · no answer = blocked, even when
        // another envelope sits in the artifacts dir (the verb's own result is the deliverable)
        if (verbUnit && rawJudged.state === 'done') {
          const filed = end.graphRunId ? writeVerbUnitReceipt({ bodyId: id, artifactsDir: body.body!.artifactsDir, stateRoot: body.stateRoot, graphId, graphRunId: end.graphRunId, verb: verbUnit.verb }) : null;
          const line = `verb ${verbUnit.verb} ${filed ? `result ${filed}` : 'left no result in its run ledger'}`;
          emit({ kind: 'output', stream: 'stdout', text: `child harness ${line}\n` });
          if (!filed) rawJudged = { ...rawJudged, state: 'blocked', reason: `${rawJudged.reason} · ${line}` };
        }
        const judged = end.stage === null && ran.exitCode === null && ran.exitSignal && capsule.stopReason === null
          ? { ...rawJudged, reason: `graph run printed no terminal (exit ${ran.exitSignal})` }
          : rawJudged;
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
        if (!workGraph && result.state === 'blocked') {
          const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
          return withImplementAbort(result, end.detail, goalId);
        }
        if (workGraph) return { ...result, reply: `work-graph ${workGraph} · ${result.reply}` };
        if (result.state === 'done' && artifact === 'pr' && verified && repo) capsule.outputPr = `${repo}#${outputNumber}`;
        return result;
      };
      // «done» is judged by its artifact BEFORE cleanup (cleanup awaits this promise · a blocked end keeps the worktree)
      const checkPr = (ref: string): boolean | null => (!ship && host.prExists ? host.prExists(ref, worktree) : null);
      const salvagePolicy = options.salvagePushPolicy !== undefined ? options.salvagePushPolicy : loadSalvagePushPolicy(policyPath);
      const rulesPolicy = options.rulesGatePolicy !== undefined ? options.rulesGatePolicy : loadRulesGatePolicy(policyPath);
      /** The salvage PR's checkout and branch (the rules gate runs there). */
      let salvaged: { readonly checkout: string; readonly branch: string } | null = null;
      const workSince = Date.now();
      const memberGoal = codeVerb ? `${goalText}\nBase commit: ${baseSha}. Your folder already starts there. Do not merge, rebase or reset onto another commit, even when the default branch has moved: the delivery is checked from this base.` : goalText;
      // A graph commits in a nested checkout. Pin the same hook even for a checkout created by an external runtime.
      const deliveryGit = (cwd: string, args: readonly string[]) => host.git(cwd,
        pushDir && args[0] === 'push' ? ['-c', 'core.hooksPath=' + pushDir, ...args] : args);
      /** The fleet pushes a member's commit: the push check waits for a free slot, longer than a body's command may run. */
      const pushSlice = (): void => pushCodeDeliverable(body.body!.artifactsDir, baseSha, args => {
        // The pre-push check reads the checkout it is run from, and a body may have committed in one it made below its own folder.
        const head = args[0] === 'push' ? args[2]?.split(':')[0] : undefined;
        const at = head ? [worktree, ...capsuleCheckouts(worktree, (c, a) => host.git(c, a))].find(c => { try { return host.git(c, ['rev-parse', 'HEAD']).trim() === head; } catch { return false; } }) : undefined;
        try { return deliveryGit(at ?? worktree, args); }
        catch (error) {
          const refused = args[0] === 'push' ? pushFeedback(pushDir)?.message : undefined;
          throw refused ? new Error(`the push of your commit was refused: ${refused}`) : error;
        }
      });
      /** What a CODE delivery still lacks. Every body kind is asked to finish it in its own session. */
      const codeGap = (): string | null => {
        try { pushSlice(); fileCodeDeliverable(body.body!.artifactsDir, baseSha, args => host.git(worktree, args)); return null; }
        catch (error) { return error instanceof Error ? error.message : String(error); }
      };
      /** What an in-process body still owes: its CODE delivery, a change to ship, or a PR. An honest blocked end owes nothing more. */
      const bodyGap = (reply: string): string | null => {
        if (codeVerb) return codeGap();
        if (doneArtifact !== 'pr' || childHarnessEndLine(reply)?.state === 'blocked' || childResultWithoutPr(reply)) return null;
        if (!ship) return prRefInReply(reply) ? null : 'no pull request is named in your last reply';
        // Commits that only came from a newer main are not work. A pattern without a wildcard would mean «everything below it».
        const changed = host.git(worktree, ['status', '--porcelain']).trim() || host.git(worktree, ['rev-list', '--max-count=1', 'HEAD', '--not', baseSha, '--remotes=origin/mai[n]']).trim();
        return changed ? null : 'there is no commit and no changed file to ship';
      };
      const runBody = async (): Promise<ChildHarnessContinueResult> => {
        firstStart.resolve();
        onPid?.(process.pid);
        turnNo = 1;
        // The body may need more than one turn; the loop itself belongs to the in-process driver.
        const end = await options.runBody!({ goal: memberGoal, workdir: { ...body, env }, cwd: worktree, signal: capsule.bodyAbort.signal,
          continues: cap, unfinished: bodyGap });
        turnNo = end.turns; capsule.brains = end.brains;
        capsule.out += end.reply;
        // HQ opens the PR of a shipped capsule, so this body owes a change instead of a PR.
        if (ship && doneArtifact === 'pr') {
          const gap = end.state === 'done' ? bodyGap(end.reply) : null;
          return gap ? { ...end, state: 'blocked', reason: `done without artifact: ${gap} (${end.reason})` } : end;
        }
        return requireDoneArtifact(end, doneArtifact, prRefInReply(end.reply), checkPr, () => {
          handbackArtifacts([worktree], body.body!.artifactsDir, baseSha, host.git);
          return readArtifactEnvelopes(body.body!.artifactsDir).envelopes.map(e => e.id);
        });
      };
      const completed = (options.runBody ? runBody() : engine === 'graph' ? runGraphOnce() : continueChildHarness({
        goal: memberGoal,
        policy: { continueCap: cap, argv: template },
        run: runTurn,
        // A CODE member's push is the fleet's, in codeGap. The note of an earlier refused push would keep it from being tried again.
        repairFeedback: () => codeVerb ? null : pushFeedback(pushDir),
        stopped: () => capsule.stopReason,
        onTurn: (turn, limit) => emit({ kind: 'output', stream: 'stdout', text: `child harness turn ${turn}/${limit} ended (cap from ${bound})\n` }),
        rejectDone: codeVerb ? codeGap : doneArtifact === 'pr' ? (reply) => doneArtifactGap(reply, checkPr) : undefined,
      }).then((end) => { capsule.brains = end.brains; return end; }).then((end) => requireDoneArtifact(end, doneArtifact, prRefInReply(end.reply), checkPr, () => {
        try { handbackArtifacts([worktree, ...nestedWorktrees(worktree)], body.body!.artifactsDir, baseSha, host.git); } catch { /* the envelope read below decides */ }
        return readArtifactEnvelopes(body.body!.artifactsDir).envelopes.map((e) => e.id);
      }))).catch((error: unknown): ChildHarnessContinueResult => ({
        state: 'blocked', turns: turnNo, sessionId: null, reply: '',
        reason: error instanceof Error ? error.message : String(error),
      })).then((end): ChildHarnessContinueResult => {
        if (codeVerb && end.state === 'done') {
          try {
            pushSlice(); // a graph runs once and never asks codeGap
            const d = fileCodeDeliverable(body.body!.artifactsDir, baseSha, args => host.git(worktree, args));
            capsule.code = d;
            return { ...end, reply: `${end.reply}\nCODE ${d.branch} ${d.base}..${d.head}` };
          } catch (error) { return { ...end, state: 'blocked', reason: `CODE validation failed: ${String(error)} · the body's last line: ${end.reply.trim().split('\n').at(-1)?.slice(0, 200) || 'none'}` }; }
        }
        // CELL-SPLITTER-THROUGH-DOOR (r1 must 2): a split child's «done» is its PR head carrying every proof shard the door scaffolded —
        // read from that head's tree (a shard the child deleted or never committed is missing there) · unreadable head = not done
        if (!splitShards.length || end.state !== 'done' || !repo) return end;
        const gap = splitShardGap(splitShards, end.reply, capsule.outputPr, repo, host);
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
            capsule.code = undefined; capsule.outputPr = null;
            emit({ kind: 'output', stream: 'stdout', text: `child harness ${resultRefusal}\n` });
            return { ...end, state: 'blocked' as const, reason: resultRefusal, reply: '' };
          }
        }
        return end;
      }).then((end) => {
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
          ...(mark ? { mark: { ...mark, subject: `repair #${target.pr}: auto-repair push mark (from ${target.head.slice(0, 12)})` } } : {}),
          ...(wanted && !mark ? { noPushWhy: 'the auto-repair push mark policy is unreadable — not pushed (fail closed)' } : {}),
          ops: { git: deliveryGit, ...(host.prHead ? { prState: () => host.prHead!(target.pr, repo)?.state ?? null } : {}) } });
        emit({ kind: 'output', stream: 'stdout', text: `child harness ${r.line}\n` });
        const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
        return endAfterRepair(end, repair, r, goalId);
      }).then((end) => {
        // CHILD-HARNESS-SALVAGE-PUSH: leftover work is committed · pushed · opened as a draft PR BEFORE cleanup (one path with the
        // artifact check above) — a supervisor's stop is never pushed · a failing salvage is named and the worktree stays.
        // CHILD-HARNESS-TIMEOUT-SALVAGE: a goal-timeout stop is salvaged like a budget end (only a supervisor's stop is not pushed),
        // from the checkout that holds the work (the graph engine commits in its own self-implement checkout).
        const supervisorStop = capsule.stopReason !== null && !isGoalTimeoutStop(capsule.stopReason);
        // SPOT-SHIP-VIA-HQ: a ship-mode capsule never pushes — its work goes on a local branch HQ fetches (a supervisor's stop is not kept)
        checkpointer?.stop(end.state === 'done', !!resultRefusal);
        if (resultRefusal) return end;
        if (ship) {
          if (supervisorStop) return end;
          const at = salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, salvagePolicy?.remote ?? 'origin', (cwd, args) => host.git(cwd, args));
          const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
          const mark = repair ? repairMark() : null;
          if (repair && !mark) return { ...end, state: 'blocked' as const, reason: 'repair mark policy unreadable' };
          const s = shipLocal({ ...(repair && mark ? { repair: { pr: repair.pr, mark } } : {}), id, goalId, goal: input.goal ?? '', baseSha, end, policy: ship, beforeShip: (head) => checkShipHead(at, pushDir, head), git: (args) => host.git(at, args) });
          if (s.line !== 'nothing to ship') emit({ kind: 'output', stream: 'stdout', text: `child harness ${s.line}\n` });
          if (repair && !s.branch) return { ...end, state: 'blocked' as const, reason: s.line };
          return endAfterShip(end, s);
        }
        if (codeVerb || repair || doneArtifact === 'envelope' || !salvagePolicy || !host.openDraftPr || !needsSalvagePush(end, supervisorStop)) return end; // a document body never opens a PR · a repair's work goes to its PR branch
        const at = salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, salvagePolicy.remote, (cwd, args) => host.git(cwd, args));
        const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
        const s = salvagePush({ id, goalId, goal: input.goal ?? '', baseSha, end, policy: salvagePolicy,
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
          ops: { git: (args) => deliveryGit(at, args), openDraftPr: (pr) => host.openDraftPr!(at, pr) } });
        if (isGoalTimeoutStop(capsule.stopReason) && !s.prUrl && s.line !== 'nothing to salvage') {
          capsule.timeoutSalvageFailure = { path: at, reason: s.line };
        }
        if (s.line !== 'nothing to salvage') emit({ kind: 'output', stream: 'stdout', text: `child harness ${s.line}\n` });
        const salvagedNo = s.pushed && s.prUrl ? prRefInReply(s.prUrl) : null;
        if (salvagedNo && repo && s.branch) { capsule.outputPr = `${repo}#${salvagedNo}`; salvaged = { checkout: at, branch: s.branch }; }
        return endAfterSalvage(end, s);
      });
      capsule.ended = completed.then(async initial => {
        let result = await deliver(initial);
        const agent = policy.runtimes.eln;
        // A CODE member pushes its own branch and reads the refusal there; every other body gets the parent's refusal back.
        const canAsk = options.runBody ? !codeVerb && !!initial.sessionId : !!agent;
        const wrapped = options.bodyWrap ?? bodyWrapLive(typeof params.goalId === 'string' ? params.goalId.trim() : '', launchEnv);
        if (!canAsk && !wrapped) return result;
        if (!repo || !pushDir || !(pushFeedback(pushDir) || wrapped)) return result;
        // The graph/agent may already have exited when the parent tries to publish. Repair the rejected checkout
        // under the same process-group stop and turn budget, then repeat the normal delivery (including PR state checks).
        const limits = settings ?? options.continueSettings ?? loadChildHarnessContinueSettings(policyPath);
        const budget = childHarnessContinueCap(limits, parseChildHarnessBudget(input.budget)).cap;
        // The hook names its folder by the real path; the driver may hold it through a link (macOS /var).
        const ownCheckout = (path: string) => [worktree, ...capsuleCheckouts(worktree, (c, a) => host.git(c, a))].some(own => own === path || (existsSync(own) && realpathSync(own) === path));
        /** null = the same session ended its repair turn · a word = it could not. */
        const askBody = async (checkout: string, words: string, stop: AbortSignal = capsule.bodyAbort.signal): Promise<string | null> => {
          const prompt = `Repair and commit in this checkout only. The harness owns push and PR creation.\n${words}`;
          if (options.runBody) {
            const fixed = await options.runBody({ goal: memberGoal, workdir: { ...body, env }, cwd: worktree, signal: stop, repair: { sessionId: initial.sessionId!, feedback: prompt } });
            turnNo += fixed.turns; capsule.out += fixed.reply; if (fixed.reply) capsule.lastReply = fixed.reply; if (fixed.brains) capsule.brains = fixed.brains;
            return fixed.state === 'done' && capsule.stopReason === null ? null : fixed.reason;
          }
          const fixed = await runTurn(withContractEln(body, wrapped ? childHarnessArgv(agent!, prompt, initial.sessionId) : fillRuntimeArgv(agent!, { goal: prompt, model: null })), checkout);
          return fixed.exitCode === 0 && capsule.stopReason === null ? null : `exit ${fixed.exitCode}`;
        };
        if (wrapped) {
          // BODY-WRAP: the steps before the push are done, so the walk names them and judges from the push on, refused or not. Its own count of
          // repairs replaces the turns the body's work has spent; a stop of the goal ends it as before.
          const wrap = loadWrapPolicy(), git = (args: string[]) => host.git(pushFeedback(pushDir)?.checkout ?? worktree, args).trim();
          const spent = turnNo, workDone = Date.now();
          let first = true, before: FolderMark | null = null, tries = 0;
          const trail: string[] = [];   // goes back in the reply: the run record stays on a pad whose state is removed with the batch
          const walk = await runBodyWrap({
            // A body without a session of its own cannot go on in it: the walk is still recorded, and its refusal goes to a person.
            acts: codeVerb ? [] : canAsk && initial.sessionId ? ['body', 'retry'] : ['retry'], turns: () => turnNo - spent,
            step: async name => {
              // Any other way the delivery failed is the PR step's word: a walk that ends in done has delivered.
              if (name === 'pr') return result.state === 'done' || salvaged ? null : result.reason || `the delivery ended ${result.state}`;
              if (name !== 'push') return null;
              if (!first && capsule.stopReason === null) result = await deliver(initial);
              first = false;
              return pushFeedback(pushDir)?.message.split('\n').slice(0, -1).join('\n') ?? null;
            },
            repair: async (refusal, ask, wallMs) => {
              const { checkout } = pushFeedback(pushDir)!;
              before = null;
              if (capsule.stopReason !== null || !ownCheckout(checkout)) return 'the goal was stopped or its folder is gone';
              before = markFolder(git);
              return refusal.act === 'retry' ? null : askBody(checkout, ask, AbortSignal.any([capsule.bodyAbort.signal, AbortSignal.timeout(wallMs)]));
            },
            fact: name => {
              const known = capsule.outputPr ?? (result.state === 'done' && prRefInReply(result.reply) ? `#${prRefInReply(result.reply)} as the body says` : null);
              if (name === 'push') return known ? undefined : { why: 'no refusal was seen' };
              if (name === 'pr') return { why: known ?? 'no PR of this body is known' };
              const why = { pick: id, place: `${hostname()} ${launchEnv.ELANOUS_LLM_MODEL ?? 'own brain'}`, prepare: `base ${baseSha.slice(0, 12)}`, start: `session ${initial.sessionId ?? 'none'}`,
                work: `${initial.state} after ${spent} turns, ${Math.round((workDone - workSince) / 1000)}s`, commit: git(['rev-parse', '--short=12', 'HEAD']) }[name];
              return { before: true, why };
            },
            undo: async () => {
              return !before || restoreFolder(git, before, `refs/body-wrap/${id}/${++tries}`);
            },
            record: row => { trail.push([row.step, row.outcome, row.code ?? (row.why && `(${row.why})`)].filter(Boolean).join(' ')); emit({ kind: 'output', stream: 'stdout', text: `body-wrap ${row.step} ${row.outcome}${row.code ? ` ${row.code}` : ''}${!row.why ? '' : ` · ${(row.why ?? '').split('\n').slice(0, 2).join(' ')}`}\n` }); },
          }, wrap, capsule.bodyAbort.signal);
          capsule.lastReply = `body-wrap: ${trail.join(' → ')}\n${capsule.lastReply ?? result.reply}`;
          return { ...result, turns: turnNo, ...(walk.ok ? {} : { reason: `${result.reason} · body-wrap: ${walk.why}` }) };
        }
        while (turnNo <= budget && capsule.stopReason === null) {
          const red = pushFeedback(pushDir);
          if (!red?.retry || !ownCheckout(red.checkout)) break;
          if (await askBody(red.checkout, red.message.split('\n').slice(0, -1).join('\n')) !== null) break;
          result = await deliver(initial);
        }
        return { ...result, turns: turnNo };
      }).catch((error: unknown): ChildHarnessContinueResult => ({
        state: 'blocked', turns: turnNo, sessionId: null, reply: '', reason: String(error),
      })).then((end) => {
        // CAPSULE-RULES-GATE-BEFORE-PR: the capsule's PR (its own · or the salvage draft) passes the rules step at its head before the
        // capsule hands it over — mechanical reds autofixed and pushed · the rest named on the end. A repair goes to its PR's own lane.
        if (resultRefusal || codeVerb || repair || ship || doneArtifact === 'envelope' || !rulesPolicy || !host.rulesGateOps || !repo) return end;
        const prNo = Number(capsule.outputPr?.split('#').at(-1) ?? (end.state === 'done' ? prRefInReply(end.reply) ?? 0 : 0));
        if (!Number.isInteger(prNo) || prNo <= 0) return end;
        // the child's own PR: the capsule checkout that sits on a branch whose remote head is this checkout's head (git only · no gh)
        const target = salvaged ?? prBranchCheckout([...capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), worktree], rulesPolicy.remote, (cwd, args) => host.git(cwd, args));
        if (!target) {
          emit({ kind: 'output', stream: 'stdout', text: `child harness rules-gate unmeasured (#${prNo}): no capsule checkout at a pushed branch head\n` });
          return end;
        }
        const r = capsuleRulesGate({ pr: prNo, branch: target.branch, policy: rulesPolicy, ops: host.rulesGateOps(target.checkout, rulesPolicy) });
        capsule.out += `${r.line}\n`;
        emit({ kind: 'output', stream: 'stdout', text: `child harness ${r.line}\n` });
        return endAfterRulesGate(end, r);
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
        if (!options.runBody || resultRefusal || ship || !repo || !pushDir || end.state !== 'done') return end;
        const pushed = prBranchCheckout([...capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), worktree], salvagePolicy?.remote ?? 'origin', (cwd, args) => host.git(cwd, args));
        const head = pushed && host.git(pushed.checkout, ['rev-parse', 'HEAD']).trim();
        if (!pushed || !head || head === baseSha || pushCheckPassed(pushDir, head)) return end;
        emit({ kind: 'output', stream: 'stdout', text: `child harness ${pushed.branch} was pushed without the push check · checking ${head.slice(0, 12)} now\n` });
        try { checkShipHead(pushed.checkout, pushDir, head); return end; }
        catch (error) {
          const why = pushFeedback(pushDir)?.message ?? String(error).split('\n')[0];
          return { ...end, state: 'blocked' as const, reason: `push check skipped by the body on ${pushed.branch} (${head.slice(0, 12)}) and refused when run: ${why}` };
        }
      }).then((end) => {
        // ELAN-ARTIFACT-HANDBACK (12-04 KD run7 aws2: all four departments wrote their envelopes into the harness worktree's artifacts/ ·
        // the PR guard then refused the PR «inventory-unknown» and nothing reached the organ): what the body made is handed back to the
        // body's artifacts dir (the contract's ELANOUS_ELAN_ARTIFACTS) before cleanup — whatever the end; the Elan still judges the end.
        try { handbackArtifacts([worktree, ...nestedWorktrees(worktree)], body.body!.artifactsDir, baseSha, host.git); } catch { /* handback never changes the end */ }
        // HETERO-M1-WORKGRAPH-RUNTIME: the plain body hands its files over BEFORE cleanup (elanous/handoff@1 · sha256 per file) —
        // done → full · goal timeout / budget stop → partial with the reason · a supervisor stop → none
        if (!hetero) return end;
        const h = writeBodyHandoff(hetero, { artifactsDir: body.body!.artifactsDir, node: id, endState: end.state, stopReason: capsule.stopReason,
          exclude: engineSettings.handoffExclude ?? [] });
        emit({ kind: 'output', stream: 'stdout', text: `child harness ${h.line}\n` });
        capsule.handoff = h.reference;
        // a «done» with no handoff (refused · failed) is blocked — never a success the next body cannot receive
        return judgeBodyEnd(end, h);
      }).then(async (end) => {
        // the capsule's own PR (a salvaged one too) is gated on THIS host before cleanup removes the checkout
        const after = options.afterDone === undefined ? capsulePregateAfterDone : options.afterDone;
        if (codeVerb || ship || recovered || end.state !== 'done' || !after || capsule.stopReason !== null || doneArtifact === 'envelope') return end;
        try {
          const head = host.git(worktree, ['rev-parse', 'HEAD']).trim();
          if (head === baseSha) return end;
          const outcome = await after(worktree, head);
          capsule.out += `${outcome.line}\n`;
          emit({ kind: 'output', stream: 'stdout', text: `${outcome.line}\n` });
        } catch { /* gating never changes the capsule's own end */ }
        return end;
      });
      try {
        await started;
      } catch (error) {
        if (repo) try { host.git(repo, ['worktree', 'remove', '--force', worktree]); } catch { /* reported below */ }
        throw error instanceof Error ? error : new Error(String(error));
      }
      void capsule.ended.then((end) => {
        capsule.end = end;
        emit({ kind: 'result', ok: end.state === 'done', summary: end.state === 'done' ? end.reply : childHarnessIncompleteSummary(end) });
      });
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
      return { tail, result: { ok: c.end.state === 'done', summary: c.end.state === 'done' ? c.end.reply : childHarnessIncompleteSummary(c.end), reply: c.lastReply ?? c.end.reply, ...(c.brains ? { brains: c.brains } : {}), ...(c.outputPr ? { outputPr: c.outputPr } : {}), ...(c.code ? { code: c.code, pid: c.pid } : {}) } };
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
        await stopChildHarnessProcess(child, options.stopGraceMs);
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

    scratchGib(id) { return scratchBodyGib(capsules.get(id)?.worktree); },

    async rss(id) {
      const c = capsules.get(id);
      return c?.current?.pid && !c.end ? host.rssBytes(c.current.pid) : null;
    },

    handoff(id) {
      return capsules.get(id)?.handoff ?? null;
    },

    end(id) {
      return capsules.get(id)?.end ?? null;
    },
  };
}

export function withImplementAbort(result: ChildHarnessContinueResult, detail: string | null, goalId: string): ChildHarnessContinueResult {
  const abort = detail?.match(/implement-abort=([a-z-]+)/u)?.[0];
  if (!abort) return result;
  return { ...result, reason: `${abort} · ${result.reason}`, reply: `${result.reply}\nCHILD_RESULT ${goalId} pr=none ${abort}` };
}
