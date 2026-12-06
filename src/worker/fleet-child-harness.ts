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
import { spawn as spawnProcess, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { HARNESS_POLICY_ENV } from '../self-implement/harness-policy.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import {
  endAfterSalvage, isGoalTimeoutStop, loadSalvagePushPolicy, needsSalvagePush, salvageCheckout, salvagePush, type SalvagePushPolicy,
} from './capsule-salvage-push.js';
import { endAfterShip, isShipMode, loadShipToHqPolicy, shipLocal, type ShipToHqPolicy } from './capsule-ship-to-hq.js';
import { capsuleRulesGate, endAfterRulesGate, liveRulesGateOps, loadRulesGatePolicy, type RulesGateOps, type RulesGatePolicy } from './capsule-rules-gate.js';
import {
  endAfterRepair, fillRepairRuntimeArgv, loadRepairTargetPolicy, repairNote, repairPushBack, repairTargetOf,
  type RepairPrHead, type RepairTarget, type RepairTargetPolicy,
} from './capsule-repair-target.js';
import {
  CHILD_HARNESS_END_INSTRUCTION,
  childHarnessContinueCap,
  continueChildHarness,
  loadChildHarnessContinueSettings,
  parseChildHarnessBudget,
  type ChildHarnessContinueResult,
  type ChildHarnessContinueSettings,
} from './child-harness-continue.js';
import {
  childHarnessEngineFor, fillGraphRuntimeArgv, graphNodeKinds, graphTerminalStatus, judgeGraphRunEnd, loadChildHarnessEngineSettings,
  nodeKindDistribution, nodeKindLine, parseGraphRunEnd, prRefInReply, readGraphRunFailure, readGraphRunPath, requireDoneArtifact,
  findCapsuleRun, latestGraphWalk, withLedgerFacts,
  type ChildHarnessEngine, type ChildHarnessEngineSettings,
} from './child-harness-graph.js';
import { fillRuntimeArgv, workerFleetPolicyPath, type FleetCleanup, type FleetDriver, type FleetDriverPolicy } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';
import { capsulePregateAfterDone, type CapsulePregateOutcome } from './capsule-pregate.js';
import { screenTail } from './fleet-hand.js';
import { readArtifactEnvelopes } from '../kit/elan-organ/artifact.js';
import { loadHeteroBodyContract, parseHandoffReference, type HeteroBodyContract, type HandoffReference } from '../kit/hetero-body/contract.js';
import { fillWorkGraphArgv, judgeBodyEnd, parseWorkGraphRunEnd, pickWorkGraph, workGraphId, workGraphInput, writeBodyHandoff } from './child-work-graph.js';
import {
  elanWorkdirBody, elanWorkdirCleanupVerdict, elanWorkdirRefusalLine, loadElanWorkdirPolicy, materializeElanWorkdir,
  resolveCurrentElanWorkdir, sweepElanAutopsy, validateElanWorkdirContract, withContractEln, writeElanAutopsyMarker,
  type ElanWorkdirContract, type ElanWorkdirPolicy,
} from './workdir-contract.js';

/** The git and process operations the driver needs — production: real git / ps; a test universe may wrap them. */
export interface ChildHarnessHost {
  git(cwd: string, args: readonly string[]): string;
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
  git: (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  start: (argv, cwd, env) => spawnProcess(argv[0]!, argv.slice(1), {
    cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env } as unknown as NodeJS.ProcessEnv, // unknown 단언: Next 타입은 ProcessEnv 에 NODE_ENV 를 필수로 더한다(PWA env 패스)
  }),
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
      const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'headRefName,headRefOid,state,isCrossRepository'], { cwd: repo, timeoutMs: 30_000 });
      if (!r.ok) return null;
      const j = JSON.parse(r.stdout.toString()) as { headRefName?: unknown; headRefOid?: unknown; state?: unknown; isCrossRepository?: unknown };
      return typeof j.headRefName === 'string' && typeof j.headRefOid === 'string' && typeof j.state === 'string'
        ? { branch: j.headRefName, head: j.headRefOid, state: j.state, crossRepository: j.isCrossRepository === true } : null;
    } catch { return null; }
  },
  rulesGateOps: liveRulesGateOps,
  rssBytes(pid) {
    try {
      return processTreeRssBytes(pid, execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' }));
    } catch { return null; }
  },
};

/** Sum RSS for a root and all descendants from one host ps snapshot; missing root is unmeasured. */
export function processTreeRssBytes(root: number, snapshot: string): number | null {
  const rows = snapshot.split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line))
    .filter((row): row is RegExpExecArray => row !== null)
    .map((row) => ({ pid: Number(row[1]), parent: Number(row[2]), rss: Number(row[3]) }));
  if (!rows.some((row) => row.pid === root)) return null;
  const included = new Set([root]);
  let previous = 0;
  while (included.size !== previous) {
    previous = included.size;
    for (const row of rows) if (included.has(row.parent)) included.add(row.pid);
  }
  const kb = rows.reduce((sum, row) => sum + (included.has(row.pid) ? row.rss : 0), 0);
  return kb > 0 ? kb * 1024 : null;
}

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
  /** The loop's end — set once, after the last turn's process exited. */
  end: ChildHarnessContinueResult | null;
  outputPr: string | null;
  /** HETERO-M1-WORKGRAPH-RUNTIME: the plain body's elanous/handoff@1 manifest (null = none written). */
  handoff: HandoffReference | null;
  ended: Promise<ChildHarnessContinueResult>;
}

/** The one line a supervisor reads for a capsule that did not finish: state · reason · turns · session · last reply. */
/** CAPSULE-RULES-GATE-BEFORE-PR: the first checkout that is on a branch whose remote head equals the checkout's HEAD — the PR head
 *  the child pushed (git only · a detached checkout or an unpushed head is not it) · null = none. */
export function prBranchCheckout(checkouts: readonly string[], remote: string, git: (cwd: string, args: readonly string[]) => string): { checkout: string; branch: string } | null {
  for (const c of checkouts) {
    try {
      const branch = git(c, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
      if (!branch || branch === 'HEAD') continue;
      const head = git(c, ['rev-parse', 'HEAD']).trim();
      const remoteHead = git(c, ['ls-remote', remote, `refs/heads/${branch}`]).trim().split(/\s+/)[0] ?? '';
      if (head && remoteHead === head) return { checkout: c, branch };
    } catch { /* not a checkout · no remote — the next one */ }
  }
  return null;
}

/** The capsule worktree's nested harness worktrees (`<worktree>.worktrees/*` · self implement makes its own branch checkout there). */
export function nestedWorktrees(worktree: string): string[] {
  const dir = `${worktree}.worktrees`;
  try { return readdirSync(dir).map(n => join(dir, n)); } catch { return []; }
}

/** Every checkout self implement made for this capsule: `<worktree>.worktrees/*` ⊕ the registered worktrees whose path holds
 *  `<capsule dir name>.worktrees/` (the harness parents them under its own worktree root — live 12-04 gcp4:
 *  `~/.elanous/worktrees/capsule-<hash>/<id>.worktrees/self-impl-…`, not next to the capsule). */
export function capsuleCheckouts(worktree: string, git: (cwd: string, args: readonly string[]) => string): string[] {
  const marker = `/${basename(worktree)}.worktrees/`;
  let registered: string[] = [];
  try {
    registered = git(worktree, ['worktree', 'list', '--porcelain']).split('\n')
      .filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length)).filter((p) => p.includes(marker));
  } catch { /* the directory scan below still answers */ }
  return [...new Set([...nestedWorktrees(worktree), ...registered])];
}

/** Copy every `artifacts/` tree the body wrote (envelopes ⊕ their files) into the body's artifacts dir · returns the copied roots. */
export function handbackArtifacts(checkouts: readonly string[], into: string): string[] {
  const copied: string[] = [];
  for (const c of checkouts) {
    const src = join(c, 'artifacts');
    if (!existsSync(src) || src === into) continue;
    mkdirSync(into, { recursive: true });
    cpSync(src, into, { recursive: true, force: false, errorOnExist: false });
    copied.push(src);
  }
  return copied;
}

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

export interface ChildHarnessDriverOptions {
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
  /** CAPSULE-RULES-GATE-BEFORE-PR policy — default: read from graphs/policies/worker-fleet.yaml · null = never gate. */
  readonly rulesGatePolicy?: RulesGatePolicy | null;
  /** hetero-body@1 contract — default: graphs/contracts/hetero-body.yaml (read only for a plain body). */
  readonly heteroContract?: HeteroBodyContract;
  /** completion → its default composition when graphs/work/<completion>.yaml is missing — default: task-hand DEFAULT_HANDS. */
  readonly workGraphFallback?: (completion: string) => string | null;
  /** SPOT-SHIP-VIA-HQ policy — default: read from graphs/policies/worker-fleet.yaml · null = never ship mode. */
  readonly shipToHqPolicy?: ShipToHqPolicy | null;
  /** the env ship mode is read from — default: this process's (the conductor launched `eln fleet batch` with it) */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export function createChildHarnessFleetDriver(host: ChildHarnessHost = realChildHarnessHost, options: ChildHarnessDriverOptions = {}): ChildHarnessFleetDriver {
  const capsules = new Map<string, Capsule>();

  const salvageAndRemove = (c: Capsule): FleetCleanup => {
    const salvaged: string[] = [];
    const left: { path: string; reason: string }[] = [];
    try {
      // this capsule's own commits → patches: the range starts at the base sha recorded at spawn. `--not --remotes` is not used —
      // a bare object store whose refs/remotes are stale would list the default branch's newer commits as the capsule's.
      const ahead = host.git(c.worktree, ['rev-list', '--reverse', `${c.baseSha}..HEAD`]).trim().split('\n').filter(Boolean);
      if (ahead.length > 0) {
        mkdirSync(c.salvageDir, { recursive: true });
        const files = host.git(c.worktree, ['format-patch', '-o', c.salvageDir, `${c.baseSha}..HEAD`]).trim();
        salvaged.push(...files.split('\n').filter(Boolean));
      }
      if (host.git(c.worktree, ['status', '--porcelain']).trim()) {
        host.git(c.worktree, ['add', '-A']);
        mkdirSync(c.salvageDir, { recursive: true });
        const diffPath = join(c.salvageDir, 'uncommitted.diff');
        writeFileSync(diffPath, host.git(c.worktree, ['diff', '--cached', '--binary', 'HEAD']));
        salvaged.push(diffPath);
      }
    } catch (error) {
      // nothing could be saved — the worktree stays (never delete work that was not salvaged)
      left.push({ path: c.worktree, reason: `salvage failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` });
      return { salvaged, removed: [], left };
    }
    // a capsule that failed by itself keeps its worktree for autopsy (the salvage above is made either way)
    const ended = c.end?.state === 'done' ? 'done' : c.stopReason !== null ? 'stopped' : 'failed';
    if (elanWorkdirCleanupVerdict(c.workdir, ended) === 'keep') {
      const reason = `kept for autopsy (${c.end?.state ?? 'no end'}: ${(c.end?.reason ?? '').slice(0, 120)}) · swept after ${c.workdir.cleanup.autopsyMaxAgeH}h`;
      try {
        writeElanAutopsyMarker(c.salvageDir, { worktree: c.worktree, repo: c.repo!, keptAt: (options.now ?? (() => new Date()))().toISOString(), reason, maxAgeH: c.workdir.cleanup.autopsyMaxAgeH });
        return { salvaged, removed: [], left, kept: [{ path: c.worktree, reason }] };
      } catch { /* no marker = nobody would sweep it — remove as usual */ }
    }
    try {
      host.git(c.repo!, ['worktree', 'remove', '--force', c.worktree]);
      return { salvaged, removed: [c.worktree], left };
    } catch (error) {
      left.push({ path: c.worktree, reason: `worktree remove failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` });
      return { salvaged, removed: [], left };
    }
  };

  return {
    id: 'child-harness',

    async spawn(input, policy: FleetDriverPolicy, emit, fleetPolicy) {
      const params = input.params ?? {};
      const paramRepo = typeof params.repo === 'string' && isAbsolute(params.repo) ? params.repo : null;
      if (!input.goal) throw new Error('a child harness needs a goal');
      if (!policy.workspaceDir || !policy.salvageDir) throw new Error('worker-fleet policy: child-harness workspace_dir and salvage_dir are required');
      // ── the workdir contract: the parent's run contract (params.workdir) or this process's, resolved once here ──
      const wpolicy = options.workdirPolicy ?? loadElanWorkdirPolicy();
      const given = params.workdir as ElanWorkdirContract | undefined;
      const baseRef = typeof params.base === 'string' && params.base ? params.base : 'HEAD';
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
      const selected = kind ? engineSettings.deliverableRuntime[kind] : undefined;
      if (kind && !selected && typeof params.runtime !== 'string') throw new Error(`deliverable kind ${kind} has no body runtime (graphs/policies/worker-fleet.yaml drivers.child-harness.deliverable_runtime: ${Object.keys(engineSettings.deliverableRuntime).join(' · ') || 'empty'})`);
      // CHILD-HARNESS-REPAIR-ON-PR-BRANCH: a goal that names the open PR it repairs runs the declared repair runtime, on that PR's head
      const repairPr = typeof params.repairPr === 'number' && Number.isSafeInteger(params.repairPr) && params.repairPr > 0 ? params.repairPr : null;
      const repairPolicy = repairPr !== null ? (options.repairTargetPolicy ?? loadRepairTargetPolicy(policyPath)) : null;
      const asked = repairPolicy ? repairPolicy.runtime : typeof params.runtime === 'string' ? params.runtime : selected ?? policy.defaultRuntime;
      // SPOT-SHIP-VIA-HQ: launched in ship mode (a preemptible host) → the no-PR twin of the code runtime · never for a repair
      const shipPolicy = repairPolicy ? null : options.shipToHqPolicy !== undefined ? options.shipToHqPolicy : loadShipToHqPolicy(policyPath);
      const ship = isShipMode(shipPolicy, options.env ?? process.env) && asked === shipPolicy!.from ? shipPolicy : null;
      const runtime = ship ? ship.runtime : asked;
      const argv = runtime ? policy.runtimes[runtime] : undefined;
      if (!argv || argv.length === 0) throw new Error(`no child-harness runtime ${runtime ?? '(none)'}`);
      const doneArtifact = engineSettings.doneArtifact.runtime[runtime!] ?? engineSettings.doneArtifact.agent;
      const engine = childHarnessEngineFor(engineSettings, runtime!);
      const codeRoot = dirname(dirname(dirname(policyPath)));
      // HETERO-M1-WORKGRAPH-RUNTIME: a plain body reads the hetero-body contract (handoff · salvage) · the contract's runtime walks the
      // completion's work graph (params.completion wins over the deliverable kind · a missing file → the completion's default composition)
      const hetero = doneArtifact === 'envelope' ? (options.heteroContract ?? loadHeteroBodyContract()) : null;
      let workGraph: string | null = null;
      if (hetero && runtime === hetero.workGraph.runtime) {
        const fallbackOf = options.workGraphFallback ?? await (async () => {
          const { DEFAULT_HANDS } = await import('../task-agent/task-hand.js');
          return (completion: string) => (DEFAULT_HANDS as Record<string, { composition: string } | undefined>)[completion]?.composition ?? null;
        })();
        const pick = pickWorkGraph(hetero, { completion: typeof params.completion === 'string' ? params.completion : null, deliverable: kind }, codeRoot, fallbackOf);
        if (!pick.ok) throw new Error(pick.refused);
        workGraph = pick.path;
      }
      const runGraphFile = workGraph ?? engineSettings.graph;
      // the graph engine judges its end by the graph's own terminals — read before anything starts (no graph = refused spawn)
      const terminals = engine === 'graph' ? (options.graphTerminals ?? graphTerminalStatus(runGraphFile, codeRoot)) : null;
      const nodeKinds = engine === 'graph' ? (options.graphNodeKinds ?? graphNodeKinds(runGraphFile, codeRoot)) : null;
      const graphId = workGraph ? workGraphId(workGraph, codeRoot) : basename(engineSettings.graph).replace(/\.ya?ml$/, '');
      const settings = engine === 'agent' ? (options.continueSettings ?? loadChildHarnessContinueSettings(policyPath)) : null;
      const { cap, bound } = settings ? childHarnessContinueCap(settings, parseChildHarnessBudget(input.budget)) : { cap: 0, bound: 'graph engine — one run to a terminal' };
      const id = randomUUID().slice(0, 12);
      // ELAN-BODY-NO-GIT-WORKDIR (12-04 installed build aws2: every KD and research-brief body was refused «run inside a git checkout»
      // in a plain folder): a body whose «done» is an envelope (document · data · media) works in its own contract dir — no repo, no
      // worktree, no git call. Only a PR body (code) checks out a worktree of the repo.
      const plain = doneArtifact === 'envelope';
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
      if (repairPolicy && repairPr !== null && repo) {
        const t = repairTargetOf(repairPr, host.prHead ? host.prHead(repairPr, repo) : null);
        if ('refused' in t) throw new Error(t.refused);
        host.git(repo, ['fetch', '-q', repairPolicy.remote, `+refs/heads/${t.target.branch}:refs/remotes/${repairPolicy.remote}/${t.target.branch}`]);
        repair = t.target;
      }
      // the verify_how block (reproduce · failing test) is code-work evidence — a non-code work-graph body gets the goal alone
      const brief = workGraph ? (input.goal ?? '').replace(/\n*<!-- verify_how -->[\s\S]*?<!-- \/verify_how -->\s*$/u, '').trim() : buildWorkerBrief(input, resolveBriefPolicy(fleetPolicy, policyPath));
      const goalText = repair && repairPolicy ? `${repairNote(repairPolicy, repair)}\n\n${brief}` : brief;
      const nowMs = (options.now ?? (() => new Date()))().getTime();
      if (!plain) try { sweepElanAutopsy(body.salvageRoot, nowMs, (r, w) => { host.git(r, ['worktree', 'remove', '--force', w]); }); } catch { /* a sweep never blocks a spawn */ }
      materializeElanWorkdir(body);
      if (plain) mkdirSync(worktree, { recursive: true });
      // agent: {goal} stays a slot every turn fills (the continue loop adds --session from the second turn on) · graph: the goal is
      // a file in the body's scratch dir ({goal_file}) · `eln` = the contract's eln
      let template: string[];
      let env: Record<string, string>;
      if (engine === 'graph') {
        const goalPath = join(body.body!.scratchDir, engineSettings.goalFile);
        writeFileSync(goalPath, `${goalText}\n`);
        const handoffIn = typeof params.handoffIn === 'string' && params.handoffIn ? params.handoffIn : null;
        template = withContractEln(body, workGraph
          ? fillWorkGraphArgv(argv, isAbsolute(workGraph) ? workGraph : join(codeRoot, workGraph),
            workGraphInput(goalText, { workdir: worktree, artifacts: body.body!.artifactsDir, goalFile: goalPath, handoffIn, handoffRef: parseHandoffReference(params.handoffRef) }))
          : fillGraphRuntimeArgv(argv, goalPath));
        // the launch stamp: the child's run ledger names the fleet-batch door and this capsule (run-origin row)
        env = { ...body.env, ELANOUS_HARNESS_ENTRANCE: engineSettings.entrance, ELANOUS_LOOP_NAME: `fleet-capsule:${id}`,
          ...(hetero && handoffIn ? { [hetero.handoff.envIn]: handoffIn } : {}) };
      } else {
        template = withContractEln(body, fillRuntimeArgv(argv, { goal: '{goal}', model: typeof params.model === 'string' ? params.model : null }));
        // the end-line instruction rides the child's harness policy (system prompt) — the goal argv stays the goal
        const parentPolicy = process.env[HARNESS_POLICY_ENV];
        env = { ...body.env, [HARNESS_POLICY_ENV]: parentPolicy ? `${parentPolicy}\n\n${CHILD_HARNESS_END_INSTRUCTION}` : CHILD_HARNESS_END_INSTRUCTION };
      }
      if (repair) template = fillRepairRuntimeArgv(template, repair);
      // the base is the caller's (a cell's head) · a repair's is the PR head · git's own default is the repo's HEAD
      const baseSha = repo ? host.git(repo, ['rev-parse', '--verify', `${repair ? repair.head : baseRef}^{commit}`]).trim() : '';
      if (repo) host.git(repo, ['worktree', 'add', '--detach', '-q', worktree, baseSha]);

      let firstStart!: { resolve: () => void; reject: (error: Error) => void };
      const started = new Promise<void>((resolve, reject) => { firstStart = { resolve, reject }; });
      let turnNo = 0;
      const capsule = {
        id, repo, worktree, plain, salvageDir: plain ? join(dirname(worktree), 'salvage') : join(body.salvageRoot!, id), baseSha,
        workdir: { ...body, base: { ref: repair ? `${repairPolicy!.remote}/${repair.branch}` : baseRef, sha: baseSha || null } },
        current: null, out: '', engine, stopReason: null, end: null, outputPr: null, handoff: null,
      } as Omit<Capsule, 'ended'> as Capsule;
      const runTurn = async (turnArgv: readonly string[]): Promise<{ out: string; exitCode: number | null }> => {
        turnNo += 1;
        let child: ChildProcess;
        try {
          child = host.start(turnArgv, worktree, env);
        } catch (error) {
          const e = new Error(`child harness turn ${turnNo} did not start: ${error instanceof Error ? error.message : String(error)}`);
          if (turnNo === 1) firstStart.reject(e);
          throw e;
        }
        if (turnNo === 1) firstStart.resolve();
        capsule.current = child;
        let out = '';
        child.stdout?.on('data', (d: Buffer) => { out += d.toString(); capsule.out += d.toString(); });
        child.stderr?.on('data', (d: Buffer) => { emit({ kind: 'output', stream: 'stderr', text: d.toString() }); });
        const exitCode = await new Promise<number | null>((resolveExit) => {
          child.once('error', () => resolveExit(null));
          child.once('close', (code) => resolveExit(code));
        });
        capsule.current = null;
        return { out, exitCode };
      };
      const runGraphOnce = async (): Promise<ChildHarnessContinueResult> => {
        emit({ kind: 'output', stream: 'stdout', text: `child harness graph run started (${runGraphFile})\n` });
        const startedMs = Date.now();
        const ran = await runTurn(template);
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
          if (end.stage === 'error' && end.graphRunId) {
            const failure = readGraphRunFailure(body.stateRoot, graphId, end.graphRunId, nodeKinds!);
            if (failure) end = { ...end, detail: failure };
          }
          // no printed stage: the latest walk's last node, when it is a terminal, is the stage reached
          const last = path?.at(-1);
          if (end.stage === null && last && terminals![last]) end = { ...end, stage: last };
        } catch { /* observation never changes the end */ }
        const judged = judgeGraphRunEnd(end, ran.exitCode, terminals!, capsule.stopReason, kinds);
        const prRef = end.prNumber !== null ? String(end.prNumber) : (end.prUrl ? prRefInReply(end.prUrl) : null);
        // a work graph's «done» is the runtime's artifact (envelope) · si-pipeline's is per terminal (pr)
        const artifact = workGraph ? doneArtifact : end.stage ? engineSettings.doneArtifact.graph[end.stage] ?? null : null;
        let verified = false;
        const result = requireDoneArtifact(judged, artifact, prRef, (ref) => {
          const seen = checkPr(ref);
          verified = seen === true && ref === String(outputNumber);
          return seen;
        }, () => {
          try { handbackArtifacts([worktree], body.body!.artifactsDir); } catch { /* the envelope read below decides */ }
          return readArtifactEnvelopes(body.body!.artifactsDir).envelopes.map((e) => e.id);
        });
        if (workGraph) return { ...result, reply: `work-graph ${workGraph} · ${result.reply}` };
        if (result.state === 'done' && artifact === 'pr' && verified && repo) capsule.outputPr = `${repo}#${outputNumber}`;
        return result;
      };
      // «done» is judged by its artifact BEFORE cleanup (cleanup awaits this promise · a blocked end keeps the worktree)
      const checkPr = (ref: string): boolean | null => (host.prExists ? host.prExists(ref, worktree) : null);
      const salvagePolicy = options.salvagePushPolicy !== undefined ? options.salvagePushPolicy : loadSalvagePushPolicy(policyPath);
      const rulesPolicy = options.rulesGatePolicy !== undefined ? options.rulesGatePolicy : loadRulesGatePolicy(policyPath);
      /** The salvage PR's checkout and branch (the rules gate runs there). */
      let salvaged: { readonly checkout: string; readonly branch: string } | null = null;
      capsule.ended = (engine === 'graph' ? runGraphOnce() : continueChildHarness({
        goal: goalText,
        policy: { continueCap: cap, argv: template },
        run: runTurn,
        stopped: () => capsule.stopReason,
        onTurn: (turn, limit) => emit({ kind: 'output', stream: 'stdout', text: `child harness turn ${turn}/${limit} ended (cap from ${bound})\n` }),
      }).then((end) => requireDoneArtifact(end, doneArtifact, prRefInReply(end.reply), checkPr, () => {
        try { handbackArtifacts([worktree, ...nestedWorktrees(worktree)], body.body!.artifactsDir); } catch { /* the envelope read below decides */ }
        return readArtifactEnvelopes(body.body!.artifactsDir).envelopes.map((e) => e.id);
      }))).catch((error: unknown): ChildHarnessContinueResult => ({
        state: 'blocked', turns: turnNo, sessionId: null, reply: '',
        reason: error instanceof Error ? error.message : String(error),
      })).then((end) => {
        // CHILD-HARNESS-REPAIR-ON-PR-BRANCH: the child's commits go back to the PR branch (a done run only · never forced) and the
        // change is judged by that branch's head, not by this worktree — then the CHILD_RESULT line names the new head
        if (!repair || !repairPolicy || !repo || capsule.stopReason !== null) return end;
        const r = repairPushBack({ target: repair, checkouts: [...capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), worktree], remote: repairPolicy.remote, repo,
          push: end.state === 'done', ops: { git: (cwd, args) => host.git(cwd, args) } });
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
        if (ship) {
          if (supervisorStop) return end;
          const at = salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, salvagePolicy?.remote ?? 'origin', (cwd, args) => host.git(cwd, args));
          const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${id}`;
          const s = shipLocal({ id, goalId, goal: input.goal ?? '', baseSha, end, policy: ship, git: (args) => host.git(at, args) });
          if (s.line !== 'nothing to ship') emit({ kind: 'output', stream: 'stdout', text: `child harness ${s.line}\n` });
          return endAfterShip(end, s);
        }
        if (repair || doneArtifact === 'envelope' || !salvagePolicy || !host.openDraftPr || !needsSalvagePush(end, supervisorStop)) return end; // a document body never opens a PR · a repair's work goes to its PR branch
        const at = salvageCheckout(worktree, capsuleCheckouts(worktree, (cwd, args) => host.git(cwd, args)), baseSha, salvagePolicy.remote, (cwd, args) => host.git(cwd, args));
        const s = salvagePush({ id, goal: input.goal ?? '', baseSha, end, policy: salvagePolicy,
          ops: { git: (args) => host.git(at, args), openDraftPr: (pr) => host.openDraftPr!(at, pr) } });
        if (s.line !== 'nothing to salvage') emit({ kind: 'output', stream: 'stdout', text: `child harness ${s.line}\n` });
        const salvagedNo = s.pushed && s.prUrl ? prRefInReply(s.prUrl) : null;
        if (salvagedNo && repo && s.branch) { capsule.outputPr = `${repo}#${salvagedNo}`; salvaged = { checkout: at, branch: s.branch }; }
        return endAfterSalvage(end, s);
      }).then((end) => {
        // CAPSULE-RULES-GATE-BEFORE-PR: the capsule's PR (its own · or the salvage draft) passes the rules step at its head before the
        // capsule hands it over — mechanical reds autofixed and pushed · the rest named on the end. A repair goes to its PR's own lane.
        if (repair || ship || doneArtifact === 'envelope' || !rulesPolicy || !host.rulesGateOps || !repo) return end;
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
        // ELAN-ARTIFACT-HANDBACK (12-04 KD run7 aws2: all four departments wrote their envelopes into the harness worktree's artifacts/ ·
        // the PR guard then refused the PR «inventory-unknown» and nothing reached the organ): what the body made is handed back to the
        // body's artifacts dir (the contract's ELANOUS_ELAN_ARTIFACTS) before cleanup — whatever the end; the Elan still judges the end.
        try { handbackArtifacts([worktree, ...nestedWorktrees(worktree)], body.body!.artifactsDir); } catch { /* handback never changes the end */ }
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
        if (end.state !== 'done' || !after || capsule.stopReason !== null || doneArtifact === 'envelope') return end;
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
      return { ref: id, registryId: `capsule:${id}`, adopt: false };
    },

    async collect(id, policy) {
      const c = capsules.get(id);
      if (!c) throw new Error(`child harness ${id} is not in this process`);
      const tail = screenTail(c.out, policy.collectTailLines);
      if (!c.end) return { tail };
      return { tail, result: { ok: c.end.state === 'done', summary: c.end.state === 'done' ? c.end.reply : childHarnessIncompleteSummary(c.end), ...(c.outputPr ? { outputPr: c.outputPr } : {}) } };
    },

    async stop(id, reason) {
      const c = capsules.get(id);
      if (!c) throw new Error(`child harness ${id} is not in this process`);
      if (c.end) return `child harness ${id} already ended`;
      c.stopReason = reason;
      const child = c.current;
      if (child) {
        try {
          if (!child.pid) throw new Error('no pid');
          process.kill(-child.pid, 'SIGTERM');
        } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
      }
      await c.ended;
      return `child harness ${id} stopped: ${reason}`;
    },

    async cleanup(id) {
      const c = capsules.get(id);
      if (!c) throw new Error(`child harness ${id} is not in this process`);
      await c.ended;
      // a plain body has nothing to salvage or remove: its work dir and artifacts are the run's own record under the universe
      if (c.plain || !existsSync(c.worktree)) return { salvaged: [], removed: [], left: [] };
      return salvageAndRemove(c);
    },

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
