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
import { spawn as spawnProcess, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { HARNESS_POLICY_ENV } from '../self-implement/harness-policy.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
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
  nodeKindDistribution, nodeKindLine, parseGraphRunEnd, prRefInReply, readGraphRunPath, requireDoneArtifact,
  type ChildHarnessEngine, type ChildHarnessEngineSettings,
} from './child-harness-graph.js';
import { fillRuntimeArgv, workerFleetPolicyPath, type FleetCleanup, type FleetDriver, type FleetDriverPolicy } from './fleet.js';
import { capsulePregateAfterDone, type CapsulePregateOutcome } from './capsule-pregate.js';
import { screenTail } from './fleet-hand.js';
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
  rssBytes(pid) {
    try {
      const kb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim());
      return Number.isFinite(kb) && kb > 0 ? kb * 1024 : null; // not-policy: ps reports KiB
    } catch { return null; }
  },
};

interface Capsule {
  readonly id: string;
  readonly repo: string;
  readonly worktree: string;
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
  ended: Promise<ChildHarnessContinueResult>;
}

/** The one line a supervisor reads for a capsule that did not finish: state · reason · turns · session · last reply. */
export function childHarnessIncompleteSummary(end: ChildHarnessContinueResult): string {
  const reply = end.reply.trim().split('\n').filter((l) => l.trim()).at(-1) ?? '';
  return `incomplete ${end.state} · ${end.reason} · turns ${end.turns} · session ${end.sessionId ?? 'none'}${reply ? ` · last reply: ${reply}` : ''}`;
}

/** The child-harness driver also answers its structured end (`{state, turns, reason, sessionId, reply}`) once it ended. */
export interface ChildHarnessFleetDriver extends FleetDriver {
  end(ref: string): ChildHarnessContinueResult | null;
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
  readonly now?: () => Date;
  /** CHILD-HARNESS-PREGATE-FROM-HOST: after a `done` capsule with commits past its base — pregate on this host · PASS → PR ready.
   *  Default = graphs/policies/pregate-host-spread.yaml `capsule_self_host` (skips on hosts it does not name) · null = off. */
  readonly afterDone?: ((worktree: string, headSha: string) => Promise<CapsulePregateOutcome>) | null;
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
        writeElanAutopsyMarker(c.salvageDir, { worktree: c.worktree, repo: c.repo, keptAt: (options.now ?? (() => new Date()))().toISOString(), reason, maxAgeH: c.workdir.cleanup.autopsyMaxAgeH });
        return { salvaged, removed: [], left, kept: [{ path: c.worktree, reason }] };
      } catch { /* no marker = nobody would sweep it — remove as usual */ }
    }
    try {
      host.git(c.repo, ['worktree', 'remove', '--force', c.worktree]);
      return { salvaged, removed: [c.worktree], left };
    } catch (error) {
      left.push({ path: c.worktree, reason: `worktree remove failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` });
      return { salvaged, removed: [], left };
    }
  };

  return {
    id: 'child-harness',

    async spawn(input, policy: FleetDriverPolicy, emit) {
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
      const runtime = typeof params.runtime === 'string' ? params.runtime : policy.defaultRuntime;
      const argv = runtime ? policy.runtimes[runtime] : undefined;
      if (!argv || argv.length === 0) throw new Error(`no child-harness runtime ${runtime ?? '(none)'}`);
      const policyPath = options.policyPath ?? workerFleetPolicyPath();
      const engineSettings = options.engineSettings ?? loadChildHarnessEngineSettings(policyPath);
      const engine = childHarnessEngineFor(engineSettings, runtime!);
      // the graph engine judges its end by the graph's own terminals — read before anything starts (no graph = refused spawn)
      const codeRoot = dirname(dirname(dirname(policyPath)));
      const terminals = engine === 'graph' ? (options.graphTerminals ?? graphTerminalStatus(engineSettings.graph, codeRoot)) : null;
      const nodeKinds = engine === 'graph' ? (options.graphNodeKinds ?? graphNodeKinds(engineSettings.graph, codeRoot)) : null;
      const graphId = basename(engineSettings.graph).replace(/\.ya?ml$/, '');
      const settings = engine === 'agent' ? (options.continueSettings ?? loadChildHarnessContinueSettings(policyPath)) : null;
      const { cap, bound } = settings ? childHarnessContinueCap(settings, parseChildHarnessBudget(input.budget)) : { cap: 0, bound: 'graph engine — one run to a terminal' };
      const id = randomUUID().slice(0, 12);
      const body = elanWorkdirBody(run, id);
      const verdict = validateElanWorkdirContract(body, {
        scope: 'body', policy: wpolicy, exists: existsSync,
        liveWorktrees: [...capsules.values()].filter((c) => !c.end).map((c) => c.worktree),
      });
      if (!verdict.ok) throw new Error(elanWorkdirRefusalLine(verdict));
      const repo = body.repo!;
      const worktree = body.body!.worktree!;
      const nowMs = (options.now ?? (() => new Date()))().getTime();
      try { sweepElanAutopsy(body.salvageRoot, nowMs, (r, w) => { host.git(r, ['worktree', 'remove', '--force', w]); }); } catch { /* a sweep never blocks a spawn */ }
      materializeElanWorkdir(body);
      // agent: {goal} stays a slot every turn fills (the continue loop adds --session from the second turn on) · graph: the goal is
      // a file in the body's scratch dir ({goal_file}) · `eln` = the contract's eln
      let template: string[];
      let env: Record<string, string>;
      if (engine === 'graph') {
        const goalPath = join(body.body!.scratchDir, engineSettings.goalFile);
        writeFileSync(goalPath, `${input.goal.trim()}\n`);
        template = withContractEln(body, fillGraphRuntimeArgv(argv, goalPath));
        // the launch stamp: the child's run ledger names the fleet-batch door and this capsule (run-origin row)
        env = { ...body.env, ELANOUS_HARNESS_ENTRANCE: engineSettings.entrance, ELANOUS_LOOP_NAME: `fleet-capsule:${id}` };
      } else {
        template = withContractEln(body, fillRuntimeArgv(argv, { goal: '{goal}', model: typeof params.model === 'string' ? params.model : null }));
        // the end-line instruction rides the child's harness policy (system prompt) — the goal argv stays the goal
        const parentPolicy = process.env[HARNESS_POLICY_ENV];
        env = { ...body.env, [HARNESS_POLICY_ENV]: parentPolicy ? `${parentPolicy}\n\n${CHILD_HARNESS_END_INSTRUCTION}` : CHILD_HARNESS_END_INSTRUCTION };
      }
      // the base is the caller's (a cell's head); git's own default is the repo's HEAD
      const baseSha = host.git(repo, ['rev-parse', '--verify', `${baseRef}^{commit}`]).trim();
      host.git(repo, ['worktree', 'add', '--detach', '-q', worktree, baseSha]);

      let firstStart!: { resolve: () => void; reject: (error: Error) => void };
      const started = new Promise<void>((resolve, reject) => { firstStart = { resolve, reject }; });
      let turnNo = 0;
      const capsule = {
        id, repo, worktree, salvageDir: join(body.salvageRoot!, id), baseSha, workdir: { ...body, base: { ref: baseRef, sha: baseSha } },
        current: null, out: '', engine, stopReason: null, end: null,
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
        emit({ kind: 'output', stream: 'stdout', text: `child harness graph run started (${engineSettings.graph})\n` });
        const ran = await runTurn(template);
        const end = parseGraphRunEnd(ran.out);
        // the node-kind distribution of THIS run, read from its runGraph ledger in the contract's state root (fail-soft: omitted)
        let kinds: string | null = null;
        try {
          const path = end.graphRunId ? readGraphRunPath(body.stateRoot, graphId, end.graphRunId) : null;
          if (path) kinds = nodeKindLine(nodeKindDistribution(path, nodeKinds!));
        } catch { /* observation never changes the end */ }
        const judged = judgeGraphRunEnd(end, ran.exitCode, terminals!, capsule.stopReason, kinds);
        const prRef = end.prNumber !== null ? String(end.prNumber) : (end.prUrl ? prRefInReply(end.prUrl) : null);
        return requireDoneArtifact(judged, end.stage ? engineSettings.doneArtifact.graph[end.stage] ?? null : null, prRef, checkPr);
      };
      // «done» is judged by its artifact BEFORE cleanup (cleanup awaits this promise · a blocked end keeps the worktree)
      const checkPr = (ref: string): boolean | null => (host.prExists ? host.prExists(ref, worktree) : null);
      capsule.ended = (engine === 'graph' ? runGraphOnce() : continueChildHarness({
        goal: input.goal,
        policy: { continueCap: cap, argv: template },
        run: runTurn,
        stopped: () => capsule.stopReason,
        onTurn: (turn, limit) => emit({ kind: 'output', stream: 'stdout', text: `child harness turn ${turn}/${limit} ended (cap from ${bound})\n` }),
      }).then((end) => requireDoneArtifact(end, engineSettings.doneArtifact.agent, prRefInReply(end.reply), checkPr))).catch((error: unknown): ChildHarnessContinueResult => ({
        state: 'blocked', turns: turnNo, sessionId: null, reply: '',
        reason: error instanceof Error ? error.message : String(error),
      })).then(async (end) => {
        // the capsule's own PR (if it opened one) is gated on THIS host before cleanup removes the checkout
        const after = options.afterDone === undefined ? capsulePregateAfterDone : options.afterDone;
        if (end.state !== 'done' || !after || capsule.stopReason !== null) return end;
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
        try { host.git(repo, ['worktree', 'remove', '--force', worktree]); } catch { /* reported below */ }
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
      return { tail, result: { ok: c.end.state === 'done', summary: c.end.state === 'done' ? c.end.reply : childHarnessIncompleteSummary(c.end) } };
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
      if (!existsSync(c.worktree)) return { salvaged: [], removed: [], left: [] };
      return salvageAndRemove(c);
    },

    async rss(id) {
      const c = capsules.get(id);
      return c?.current?.pid && !c.end ? host.rssBytes(c.current.pid) : null;
    },

    end(id) {
      return capsules.get(id)?.end ?? null;
    },
  };
}
