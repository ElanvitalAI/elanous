import { policiesDir } from '../kit/ops-values/reader.js';
import { endAfterSalvage, salvagePush, loadSalvagePushPolicy } from './capsule-salvage-push.js';
import { dirname, join } from 'node:path';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { CapsuleView } from './capsule-workspace-view.js';
import { batchCommitterName } from './fleet-child-harness-worktree.js';
import { openWorkspaceStore } from './capsule-workspace-store.js';
import { remoteFrom, securityResultRefusal } from './capsule-security-result.js';
import { shipLocal, loadShipToHqPolicy, isShipMode } from './capsule-ship-to-hq.js';
// FLEET-SUBAGENT-CAPSULE-PATH: one process owns the registry; each agent gets the capsule's own checkout and artifacts.
// SUBAGENT-VERB-MAKE-L2B: L2b runs in a CoW tree (APFS clone / overlay / reflink / copy), gates test execution by test peak,
// runs changed-file Bun tests + tsc typecheck before committing via git plumbing, and surfaces L3 promotion without burning attempts.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createSubagentFleetDriver, agentRegistrySubagentPort } from './fleet-subagent.js';
import {
  elanWorkdirBody, elanWorkdirCleanupVerdict, loadElanWorkdirPolicy, materializeElanWorkdir,
  resolveCurrentElanWorkdir, validateElanWorkdirContract, withContractEln, writeElanAutopsyMarker,
} from './workdir-contract.js';
import {
  isolationCatalog, isolationLedgerReader, isolationTags, l2bPromotionReason,
  recordCapsuleWorkspace, resolveCapsuleIsolation, validateSubagentWorkspace,
  type IsolationPorts, type SnapshotLease,
} from './capsule-isolation.js';
import { prepareStaticReview } from './subagent-static-review.js';
import { runSnapshotTool } from './capsule-snapshot-tools.js';
import { acquireLiveSnapshot } from './capsule-snapshot-live.js';
import {
  collectCowVerificationTargets, commitCowPlumbing, committableChanges, createTestSlotGate, diffCowTree,
  materializeCowTree, runChangedBunTests, runChangedTypecheck, type CowWorkspace,
} from './capsule-cow.js';
import { loadFleetBatchPolicy, liveBatchHost } from './fleet-batch.js';
import { workerFleetPolicyPath } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';
import { screenTail } from './fleet-hand.js';
import { loadWorkerCapabilityPolicy } from './capability-policy.js';
import { AgentRegistry, collectAgentText } from '../agent/registry.js';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { AgentSpawnOpts, AgentTask } from '../agent/types.js';
import type { SubagentDelivery } from '../agent/graph-body.js';
import { runGraph } from '../graph-runner/runner.js';
import { fileFleetHandoff, writeBodyHandoff, writeVerbUnitReceipt } from './child-work-graph.js';
import { loadHeteroBodyContract, type HandoffReference } from '../kit/hetero-body/contract.js';
import { watchUnitOutput } from '../../scripts/graph-units/verbs/watch.js';
import { askedBrain, rideBrain } from './fleet-capsule-brain.js';
import { liveRelay, RELAY_ENV, relayHandoverPrompt } from './subagent-relay-live.js';
import { handoverRecorder } from './handover-note.js';
import { subagentContextState } from '../agent/context.js';
import { capsuleTools, endBodyShells, toolsNamedBy } from './capsule-tools.js';
import { freshCapsuleMain } from './fleet-child-harness-worktree.js';
import { relaySubagentPort } from './subagent-relay.js';
import type { SubagentCheckpoint } from './subagent-checkpoint.js';
import { askDoctorHere, onceBeforeBlocked } from './ask-doctor.js';
import { GAVE_UP } from './open-rows.js';
import { askBudget, blockedEvidence, blockedInOwnWords, FLEET_STEP, folderMark, judgeBlockedClaim, type BlockedVerdict } from './blocked-claim.js';
import { bodyNeedsCheckout, loadChildHarnessEngineSettings } from './child-harness-graph.js';
import { CHILD_HARNESS_END_INSTRUCTION, childHarnessEndLine, continueChildHarness, loadChildHarnessContinueSettings, type ChildHarnessContinueResult } from './child-harness-continue.js';
import { stopChildHarnessProcess } from './child-harness-process.js';
import { fillRuntimeArgv } from './fleet-runtime.js';
import { HARNESS_POLICY_ENV } from '../self-implement/harness-policy.js';
import { loadWorkerFleetPolicy } from './fleet.js';
import type { createResidenceHands, RunCapsuleBody } from './residence-hands.js';
import {
  createChildHarnessFleetDriver, realChildHarnessHost,
  type CapsuleBodyInput, type ChildHarnessDriverOptions, type ChildHarnessHost,
} from './fleet-child-harness.js';
import { attachCapsuleDependencies } from './capsule-dependencies.js';
import { snapshotFs } from './capsule-snapshot-posix.js';
import type { FleetCleanup, FleetDriver, FleetDriverCollect, PromotionOutcome } from './fleet.js';

export type CapsuleAgentOptions = (body: CapsuleBodyInput) => Omit<AgentSpawnOpts, 'prompt' | 'label'>;
const WATCH_GRAPH_PATH = fileURLToPath(new URL('../../graphs/units/verbs/watch.yaml', import.meta.url));
const WATCH_GRAMMAR = /^(?:pr-merged|pregate-receipt|cell-status|seat-idle|file-exists|mail-from):.+$/u;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function observedBrain(task: AgentTask | undefined, base: Omit<AgentSpawnOpts, 'prompt' | 'label'>): { provider: string; model: string } | undefined {
  const provider = base.provider?.name;
  const model = task?.definition.model ?? base.definition.model ?? base.provider?.defaultModel;
  return provider && model ? { provider, model } : undefined;
}

async function runSubagentWatchUnit(input: {
  readonly runId: string;
  readonly bodyId: string;
  readonly stateRoot: string;
  readonly artifactsDir: string;
  readonly goal: string;
  readonly context: Record<string, unknown>;
  readonly prior: Record<string, unknown>;
  readonly overReach: number;
  readonly refusedTools: readonly string[];
  readonly writeToolCalls: number;
  readonly brain?: { readonly provider: string; readonly model: string };
  readonly agentText: string;
}): Promise<{ ok: boolean; runId: string; receipt: string | null; reason?: string }> {
  const hasPredicate = input.context.condition !== undefined || input.context.predicate !== undefined
    || (typeof input.context.watch === 'string' && input.context.watch.trim().length > 0)
    || WATCH_GRAMMAR.test(input.goal.trim());
  const graphRun = await runGraph(WATCH_GRAPH_PATH, {
    runId: input.runId,
    input: { ask: input.goal, context: input.context, prior: input.prior },
    quiet: true,
    routeGraphEvents: false,
    deps: {
      root: input.stateRoot,
      runBash: async (_command, opts) => {
        const ctxPath = opts.env?.ELANOUS_GRAPH_CONTEXT;
        const graphCtx = ctxPath ? JSON.parse(readFileSync(ctxPath, 'utf8')) as { input?: Record<string, unknown> } : {};
        const unitInput = graphCtx.input ?? { ask: input.goal, context: input.context, prior: input.prior };
        const baseOut = hasPredicate
          ? await watchUnitOutput(unitInput)
          : {
              outcome: 'done' as const,
              result: { met: true, key: 'subagent-watch', detail: input.agentText.trim() || 'observed' },
              evidence: { method: 'subagent-l0', observedAt: new Date().toISOString() },
            };
        const out = {
          ...baseOut,
          evidence: {
            ...baseOut.evidence,
            workspaceLevel: 'L0',
            overReach: input.overReach,
            refusedTools: input.refusedTools,
            writeToolCalls: input.writeToolCalls,
            ...(input.brain ? { brain: input.brain } : {}),
          },
        };
        return { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: '' };
      },
    },
  });
  if (graphRun.status !== 'done') {
    return { ok: false, runId: graphRun.runId, receipt: null, reason: `verb watch ended ${graphRun.path.at(-1) ?? graphRun.status}` };
  }
  const receipt = writeVerbUnitReceipt({
    bodyId: input.bodyId,
    artifactsDir: input.artifactsDir,
    stateRoot: input.stateRoot,
    graphId: graphRun.graphId,
    graphRunId: graphRun.runId,
    verb: 'watch',
    bodyKind: 'subagent',
  });
  return receipt
    ? { ok: true, runId: graphRun.runId, receipt }
    : { ok: false, runId: graphRun.runId, receipt: null, reason: 'verb watch left no receipt' };
}

interface L2bRunState {
  readonly id: string;
  readonly registryId: string;
  readonly controller: AbortController;
  readonly cow: CowWorkspace;
  readonly workdir: ReturnType<typeof elanWorkdirBody>;
  readonly snapshot: SnapshotLease;
  readonly steer: (text: string) => string;
  readonly abort: () => void;
  readonly done: Promise<{
    readonly ok: boolean;
    readonly summary: string;
    readonly tail: string;
    readonly outputPr?: string;
    readonly promotion?: PromotionOutcome;
    readonly commit?: string;
    readonly branch?: string;
  }>;
  result: {
    readonly ok: boolean;
    readonly summary: string;
    readonly tail: string;
    readonly outputPr?: string;
    readonly promotion?: PromotionOutcome;
    readonly commit?: string;
    readonly branch?: string;
  } | null;
  released: boolean;
}

async function acquireFallbackSnapshot(
  repo: string,
  baseSha: string,
  stateRoot: string,
  git: ChildHarnessHost['git'],
): Promise<SnapshotLease> {
  try {
    return await acquireLiveSnapshot(repo, baseSha, 'fleet-subagent', stateRoot, git);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!msg.includes('Snapshot has no dependency lockfile')) throw error;
    const snapRoot = join(stateRoot, 'capsule-ws', 'snap', `${baseSha}-raw`);
    const tree = join(snapRoot, 'tree');
    if (!existsSync(join(snapRoot, 'READY'))) {
      snapshotFs.remove(snapRoot);
      mkdirSync(tree, { recursive: true });
      const archive = join(snapRoot, 'source.tar');
      git(repo, ['archive', '--format=tar', `--output=${archive}`, baseSha]);
      execFileSync('tar', ['-xf', archive, '-C', tree], { stdio: 'pipe' });
      rmSync(archive, { force: true });
      snapshotFs.seal(tree);
      snapshotFs.atomic(join(snapRoot, 'READY'), { sha: baseSha, raw: true });
    }
    return { root: tree, release: () => {} };
  }
}

function dirBytes(path: string): number {
  if (!existsSync(path)) return 0;
  const s = lstatSync(path);
  if (!s.isDirectory()) return s.size;
  return readdirSync(path).reduce((sum, name) => sum + dirBytes(join(path, name)), 0);
}

/** A-FAILURE-SAYS-WHAT-FAILED: the last tool of a body with its last output line. A body may print a token, so both are masked before they are cut:
 *  half a token is no longer known as one. */
export function lastToolLine(name: string, args: Record<string, unknown>, result: unknown): string {
  const r = (result && typeof result === 'object' ? result : { output: result }) as { error?: unknown; stderr?: unknown; output?: unknown; exitCode?: unknown };
  const said = redactSecretText(String(r.error || r.output || r.stderr || (r.exitCode === undefined ? 'no output' : `exit ${String(r.exitCode)}`))).trim().split('\n').at(-1)!.trim();
  return `${name} ${redactSecretText(String(args.command ?? args.file_path ?? args.path ?? args.pattern ?? '')).slice(0, 80)}`.trim() + ` → ${said.slice(0, 120)}`; // not-policy: length of one line
}

export function createSubagentCapsuleFleetDriver(
  registry: AgentRegistry,
  agentOptions: CapsuleAgentOptions,
  host: ChildHarnessHost = realChildHarnessHost,
  options: Omit<ChildHarnessDriverOptions, 'runBody'> = {},
  isolation: IsolationPorts = {},
  /** A residence keeps the folder work off its event loop: these hands prepare the workspace and run the capsule lifecycle elsewhere. */
  hands?: ReturnType<typeof createResidenceHands>,
): FleetDriver {
  const light = new Map<string, FleetDriver>();
  const l2bRuns = new Map<string, L2bRunState>();
  const handoffs = new Map<string, HandoffReference>();
  const testSlotGate = isolation.testSlotGate ?? createTestSlotGate();
  const releaseSnapshot = async (entry: L2bRunState) => {
    if (entry.released) return;
    entry.released = true;
    await entry.snapshot.release();
  };
  // A batch passes the same run contract to every body. Cache failures too: an
  // unreadable main must not fall back to this server's stale checkout.
  const batchMain = new WeakMap<object, { sha?: string; error?: string }>();
  const ask = (id: string, text: string) => collectAgentText(registry.resume(id, text).events)
    .then(reply => ({ ok: true, text: reply }), (error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : String(error) }));
  type Claimed = Pick<Parameters<CapsuleAgentOptions>[0], 'goal' | 'cwd' | 'workdir' | 'signal'> & { readonly goalId?: string };
  /** BLOCKED-NEEDS-EVIDENCE: every way a subagent ends goes through this judge. null = its text claims no blocker. */
  const claimJudge = (body: Claimed) => {
    const check = blockedEvidence({ goal: body.goal, artifactsDir: body.workdir.body!.artifactsDir, git: args => host.git(body.cwd, args) });
    const doctor = onceBeforeBlocked(isolation.askDoctor ?? (async () => null), body.goalId);
    // `open` = its work is not delivered. Then the line «BLOCKED: …», which the runner teaches every subagent, says blocked too.
    return async (text: string, continued: number, goesOn = true, open = true): Promise<BlockedVerdict | null> => {
      if (childHarnessEndLine(text)?.state !== 'blocked' && !(open && blockedInOwnWords(text))) return null;
      const own = judgeBlockedClaim({ said: text, continued, check }), claim = goesOn ? await doctor(text, own) : own; // an ended session cannot use an answer
      debug.log('capsule.workspace', 'blocked-claim', { body: body.workdir.body!.id, accepted: claim.accept, ...(claim.accept ? { kind: claim.kind, evidence: claim.evidence.slice(0, 200) } : {}) });
      return claim;
    };
  };
  /** The light bodies (L0, L1, L2a) end here. A body that still says blocked is never ok, and says which kind it was or that it gave up.
   *  Their answer is the delivery, so «BLOCKED: …» about one side check in it is no blocked end. */
  const settled = async (id: string, first: Promise<{ ok: boolean; text: string }>, body: Claimed, mark: () => string) => {
    let result = await first;
    const limits = options.continueSettings ?? loadChildHarnessContinueSettings(join(policiesDir(), 'worker-fleet.yaml'));
    const judge = claimJudge(body), asks = askBudget(limits.maxContinues, mark, limits.maxTotal);
    const goesOn = () => result.ok && !body.signal.aborted && registry.canResume(id) && asks.left();
    let claim = await judge(result.text, 0, goesOn(), false);
    while (result.ok && claim && !claim.accept && !body.signal.aborted && registry.canResume(id) && asks.take()) {
      result = await ask(id, claim.next);
      claim = await judge(result.text, asks.asked, goesOn(), false);
    }
    return claim ? { ok: false, text: `${result.text}\n${claim.accept ? `blocked on ${claim.kind}: ${claim.evidence}` : 'gave up with work left'}` } : result;
  };
  const runBody: RunCapsuleBody = async body => {
    const workspace = body.workdir.workspace!;
    const started = body.workdir.repo ? host.git(body.cwd, ['rev-parse', '--verify', 'HEAD^{commit}']).trim() : null;
    validateSubagentWorkspace(workspace, () => undefined);
    if (body.workdir.repo && !hands) attachCapsuleDependencies(body.workdir.repo, body.cwd);
    if (body.repair && !registry.canResume(body.repair.sessionId)) return { state: 'blocked', turns: 0, sessionId: body.repair.sessionId, reply: '', reason: 'the session is gone' };
    // BODY-HANDOVER-NOTE: what this body knows, for the one that goes on when it is cut
    let lastTool = '';
    const note = (name: string, args: Record<string, unknown>, result: unknown): void => { lastTool = lastToolLine(name, args, result); };
    const record = handoverRecorder(body.workdir.body!.artifactsDir, () => subagentContextState(registry.get(live())?.messages ?? []));
    // One count of asks for the graph's ARG repair and the loop below, so the two never multiply.
    let checking = !body.repair;
    // BLOCKED-NEEDS-EVIDENCE: a blocked line ends the body only with evidence, and asks are counted while nothing changes in the folder.
    const asks = askBudget(body.continues ?? 0, () => folderMark(body.cwd, args => host.git(body.cwd, args)), body.most), judge = claimJudge(body);
    let claim = null as BlockedVerdict | null, gaveUp = false;
    const delivery: SubagentDelivery = {
      open: () => checking,
      gap: async text => {
        const missing = await body.unfinished?.(text, { open: !body.signal.aborted && asks.left() }) ?? null;
        gaveUp = !!missing?.startsWith(GAVE_UP);
        // The work is there and only the push or the pull request is named: that is the fleet's own step, so the delivery takes over.
        claim = body.unfinished && missing === null && FLEET_STEP.test(childHarnessEndLine(text)?.text ?? '') ? null : await judge(text, asks.asked, !body.signal.aborted && asks.left(), missing !== null || !body.unfinished);
        return missing ?? (claim ? 'the goal is open and your last turn said blocked' : null);
      },
      take: () => !gaveUp && !claim?.accept && !body.signal.aborted && asks.take(),
      ask: gap => {
        debug.log('capsule.workspace', 'body-continued', { body: body.workdir.body!.id, turn: asks.asked + 1, gap: gap.slice(0, 300) });
        return `The work is not delivered yet: ${gap}\nYour changes are still in ${body.cwd}. Finish what is missing, then end your turn.${claim && !claim.accept ? `\n${claim.next}` : ''}`;
      },
    };
    const optionsOf = (signal: AbortSignal) => {
      const o = isolationCatalog({ ...agentOptions({ ...body, signal }), cwd: body.cwd, delivery }, workspace, body.cwd), call = o.dispatchTool;
      return call ? { ...o, async dispatchTool(name: string, args: Record<string, unknown>, stop?: AbortSignal) { const result = await call(name, args, stop); record(name, args, result); note(name, args, result); return result; } } : o;
    };
    const escalatedEnd: { value: ChildHarnessContinueResult | null } = { value: null };
    const escalateToChildHarness = (baton: SubagentCheckpoint, reason: string, relaySignal: AbortSignal) => {
      const stopSignal = AbortSignal.any([body.signal, relaySignal]);
      const id = `child-harness:${body.workdir.body!.id}`;
      if (stopSignal.aborted) return { id, done: Promise.resolve({ ok: false, text: 'Relay cancelled' }) };
      const policyPath = options.policyPath ?? join(policiesDir(), 'worker-fleet.yaml');
      const fleetPolicy = loadWorkerFleetPolicy(policyPath);
      const continueSettings = options.continueSettings ?? loadChildHarnessContinueSettings(policyPath);
      const runtimeArgv = fleetPolicy.drivers['child-harness']?.runtimes.eln ?? ['eln', 'agent', '--json', '{goal}'];
      const model = body.workdir.env.ELANOUS_LLM_MODEL ?? null;
      const template = withContractEln(body.workdir, fillRuntimeArgv(runtimeArgv, { goal: '{goal}', model }));
      const parentPolicy = (options.env ?? process.env)[HARNESS_POLICY_ENV];
      const env: Record<string, string> = {
        ...body.workdir.env,
        [HARNESS_POLICY_ENV]: [...(parentPolicy ? [`${parentPolicy}\n`] : []), CHILD_HARNESS_END_INSTRUCTION].join('\n'),
      };
      const prompt = relayHandoverPrompt(baton, reason, body.cwd, 'child-harness');
      const cap = body.continues ?? continueSettings.maxContinues;
      const most = body.most ?? continueSettings.maxTotal;
      const blockedCheck = blockedEvidence({ goal: body.goal, artifactsDir: body.workdir.body!.artifactsDir, git: args => host.git(body.cwd, args) });
      const runTurn = async (turnArgv: readonly string[]): Promise<{ out: string; exitCode: number | null }> => {
        if (stopSignal.aborted) return { out: '', exitCode: null };
        const child = host.start(turnArgv, body.cwd, env);
        let out = '';
        child.stdout?.on('data', (d: Buffer | string) => { out += d.toString(); });
        child.stderr?.on('data', (d: Buffer | string) => { out += d.toString(); });
        const onAbort = () => { void stopChildHarnessProcess(child, options.stopGraceMs).catch(() => {}); };
        stopSignal.addEventListener('abort', onAbort, { once: true });
        if (stopSignal.aborted) onAbort();
        return await new Promise<{ out: string; exitCode: number | null }>(resolve => {
          let settled = false;
          const finish = (exitCode: number | null, extra = '') => {
            if (settled) return;
            settled = true;
            stopSignal.removeEventListener('abort', onAbort);
            resolve({ out: extra ? `${out}\n${extra}` : out, exitCode });
          };
          child.once('error', error => finish(null, error.message));
          child.once('close', code => finish(code));
        });
      };
      const done = continueChildHarness({
        goal: prompt,
        policy: { continueCap: cap, mostCap: most, argv: template },
        run: runTurn,
        stopped: () => stopSignal.aborted ? 'aborted' : null,
        mark: () => folderMark(body.cwd, args => host.git(body.cwd, args)),
        rejectDone: reply => delivery.gap(reply),
        judgeBlocked: (reply, continued) => judgeBlockedClaim({ said: reply, continued, check: blockedCheck }),
      }).then(end => {
        escalatedEnd.value = end;
        if (stopSignal.aborted) return { ok: false, text: 'Relay cancelled' };
        return end.state === 'done'
          ? { ok: true, text: end.reply }
          : { ok: false, text: end.reason || end.reply || 'child-harness ended blocked' };
      }, error => ({ ok: false, text: error instanceof Error ? error.message : String(error) }));
      return { id, done };
    };
    const relay = !body.repair && body.workdir.repo && (options.env ?? process.env)[RELAY_ENV] === '1' ? liveRelay({ registry, goal: body.goal, cell: body.workdir.body!.id, workspace: body.cwd,
      base: host.git(body.cwd, ['rev-parse', 'HEAD']).trim(), stateRoot: body.workdir.stateRoot, git: args => host.git(body.cwd, args),
      options: signal => optionsOf(AbortSignal.any([body.signal, signal])), escalate: escalateToChildHarness }) : null;
    const port = relay ? relaySubagentPort(relay.port, relay.port.relay!) : agentRegistrySubagentPort(registry, optionsOf(body.signal));
    const run = body.repair ? { id: body.repair.sessionId, done: ask(body.repair.sessionId, body.repair.feedback) }
      : port.spawn({ goal: body.goal, label: body.workdir.body!.id, owner: 'fleet' });
    // A handed-over body keeps its first id for the fleet; the registry knows the subagent that works now.
    const live = () => relay?.current() ?? run.id;
    const abort = () => { if (!port.abort(run.id)) registry.abort(live()); };
    body.signal.addEventListener('abort', abort, { once: true });
    if (body.signal.aborted) abort();
    try {
      let result = await run.done;
      const escalated = relay?.escalated() ?? false;
      // A model may end its turn before the delivery exists. The same session is asked to finish, as the child harness does.
      let gap = checking && !escalated ? await delivery.gap(result.text) : null;
      while (gap && result.ok && registry.canResume(live()) && delivery.take()) {
        result = await ask(live(), delivery.ask(gap));
        gap = await delivery.gap(result.text);
      }
      if (!checking && !escalated) claim = await judge(result.text, 0, false);
      const turns = (escalated ? (escalatedEnd.value?.turns ?? 1) : 1) + asks.asked;
      const task = escalated ? undefined : registry.get(live());
      const brains = escalated ? escalatedEnd.value?.brains : task?.answeredBy;
      const end = childHarnessEndLine(result.text);
      const fleetStep = checking && gap === null && end?.state === 'blocked' && FLEET_STEP.test(end.text);
      const ok = result.ok && !gaveUp && (end?.state !== 'blocked' || fleetStep) && (escalated || task?.state === 'done') && !body.signal.aborted
        && !result.text.includes('[subagent incomplete');
      const incomplete = result.text.match(/\[subagent incomplete\s*·\s*reason:\s*([^\]\n·]+)/)?.[1]?.trim();
      const cause = body.signal.aborted ? 'fleet stopped it' : task?.error || (!result.ok ? result.text : '') || incomplete;
      const reason = ok ? `subagent completed${lastTool ? ` · last tool ${lastTool}` : ''}` : gaveUp && !claim?.accept && end?.state !== 'blocked' ? gap! : end?.state === 'blocked' ? claim?.accept ? `the body is blocked on ${claim.kind}: ${claim.evidence}` : claim && !claim.accept ? `${asks.asked ? 'the body gave up with work left' : 'the body ended blocked'}: ${claim.next} · child claim: ${end.text}` : `the body ended blocked: ${end.text}`
        : `subagent incomplete or aborted${cause ? `: ${cause}` : ''}`;
      return { state: ok ? 'done' : 'blocked', turns, sessionId: live(), ...(brains?.length ? { brains } : {}),
        reply: started ? `started-from=${started}\n${result.text}` : result.text, reason: redactSecretText(reason).replace(/\s+/g, ' ').trim().slice(0, 300) };
    } finally { await endBodyShells(body.cwd && existsSync(body.cwd) ? realpathSync(body.cwd) : body.cwd); checking = false; body.signal.removeEventListener('abort', abort); }
  };
  const capsule = hands ? hands(runBody, options.env) : createChildHarnessFleetDriver(host, { ...(isolation.askDoctor ? { askDoctor: isolation.askDoctor } : {}), ...options, runBody });
  return {
    ...capsule, id: 'subagent',
    async spawn(input, driverPolicy, emit, fleetPolicy, onPid) {
      const params = input.params ?? {};
      let run = params.workdir as import('./workdir-contract.js').ElanWorkdirContract | undefined
        ?? resolveCurrentElanWorkdir({ run: randomUUID(), repo: typeof params.repo === 'string' ? params.repo : null });
      if (typeof params.base === 'string' && params.base) run = { ...run, base: { ref: params.base, sha: null } };
      const environment = options.env ?? process.env;
      const explicitlyBased = (typeof params.base === 'string' && !!params.base) || !!params.repairPr
        || !!run.base.sha || run.base.ref !== 'HEAD' || !!environment.ELANOUS_UNIVERSE_HEAD_SHA
        || !!environment.ELANOUS_UNIVERSE_PATCH_HASH;
      if (run.repo && !explicitlyBased) {
        const key = params.workdir && typeof params.workdir === 'object' ? params.workdir : run;
        let main = batchMain.get(key);
        if (!main) {
          try { main = { sha: freshCapsuleMain(run.repo, host.git) }; }
          catch { main = { error: 'subagent-main-unavailable: cannot read or prepare remote main' }; }
          batchMain.set(key, main);
        }
        if (!main.sha) throw Error(main.error);
        run = { ...run, base: { ref: main.sha, sha: main.sha } };
      }
      if (params.brainEnv && typeof params.brainEnv === 'object') { const env = { ...run.env }; rideBrain(env, params.brainEnv as Record<string, unknown>); run = { ...run, env }; }
      const read = isolation.read ?? isolationLedgerReader(run.stateRoot);

      let workspace = resolveCapsuleIsolation(isolationTags(params, read), read);
      const levels = ['L0', 'L1', 'L2a', 'L2b', 'L3'] as const;
      const floor = levels.find(l => l === params.isolationLevel);
      if (floor && levels.indexOf(floor) > levels.indexOf(workspace.level)) workspace = { ...workspace, level: floor, tag: `isolationLevel:${floor}` };
      const recordRow = isolation.record ?? (r => recordCapsuleWorkspace(run.stateRoot, r));
      const kind = typeof params.deliverable === 'string' ? params.deliverable : null;
      const settings = kind ? options.engineSettings ?? loadChildHarnessEngineSettings(join(policiesDir(), 'worker-fleet.yaml')) : null;
      // A standalone plain deliverable must still pass the child lifecycle's envelope check.
      // A verb's inferred deliverable is not a request for that lifecycle: its isolation
      // is determined by the ladder, and its result is recorded outside the checkout.
      if (!params.verb && kind && settings && settings.deliverableRuntime[kind] && !bodyNeedsCheckout(settings, kind) && levels.indexOf(workspace.level) < levels.indexOf('L2b'))
        workspace = { ...workspace, level: 'L2b' };
      // Explicit standalone deliverables need the child lifecycle's envelope validation.
      // Verb-driven L2b work still uses the CoW execution path.
      const standaloneDeliverable = !params.verb && !!kind && !!settings?.deliverableRuntime[kind] && !bodyNeedsCheckout(settings, kind);
      // A repair of a pull request begins at that request's head, keeps that start in its end line and leaves a repair mark: the child lifecycle
      // does all three. The copied folder begins at main (2027-01-01: 36 finished repairs of two hours were made on main and refused at HQ).
      // A goal of the code kind is told to take main in, to run its scene and to commit: it needs a checkout with git. In the copied folder there is none
      // (2027-01-01: of 85 such bodies 73 came back without a change, «not a git repository», and only their logs were sent).
      const code = isolationTags(params, read).includes('kind:code');
      const onLifecycle = standaloneDeliverable || !!params.repairPr || code;
      if (workspace.level !== 'L2b' || onLifecycle) {
        const row = { ...workspace, goal: input.goal ?? '', root: null as string | null };
        recordRow(row);
        emit({ kind: 'state', state: 'working', message: JSON.stringify({ kind: 'capsule-workspace', ...row }) });
      }
      validateSubagentWorkspace(workspace, read);
      // L2b code needs git, tests and the pre-push type check on a checkout, so it keeps the worktree lifecycle below.
      if (workspace.level === 'L2a' && isolation.acquireSnapshot) {
        const repo = run.repo!; const baseSha = host.git(repo, ['rev-parse', run.base.sha ?? run.base.ref]).trim();
        let mainUrl: string | undefined;
        try { mainUrl = remoteFrom(repo, host.git(repo, ['remote', 'get-url', 'origin']).trim()); } catch { /* no main: count every change */ }
        const asked = Date.now(), snapshot = await isolation.acquireSnapshot(repo, baseSha, run.stateRoot, workspace), id = randomUUID(), snapshotMs = Date.now() - asked;
        const allowedPaths = Array.isArray(params.allowedPaths) ? params.allowedPaths.map(String) : undefined;
        const path = join(run.stateRoot, 'capsule-overlays', id);
        mkdirSync(path, { recursive: true });
        const root = realpathSync(path), view = new CapsuleView(snapshot.root, join(root, 'upper'), allowedPaths);
        const store = openWorkspaceStore(run.stateRoot);
        store.register(root, repo, 'capsule-ws', baseSha);
        const recordMount = (path?: string, active = true) => store.port.exclusive(() => {
          const row = store.port.row!(root)!;
          store.port.put({ ...row, lower: snapshot.root, upper: view.upper, salvageBeforeUnmount: true, mounts: path ? active ? [...new Set([...row.mounts, path])] : row.mounts.filter(m => m !== path) : row.mounts } as typeof row);
        });
        recordMount();
        const body = { goal: input.goal ?? '', ...((input.cellId || (typeof params.goalId === 'string' && params.goalId)) ? { goalId: input.cellId || String(params.goalId) } : {}), workdir: elanWorkdirBody({ ...run, workspace, base: { ref: baseSha, sha: baseSha } }, id, { worktree: false }),
          cwd: snapshot.root, signal: new AbortController().signal, overlay: { view, recordMount } };
        const port = agentRegistrySubagentPort(registry, { ...agentOptions(body), cwd: body.cwd });
        let stopped = false;
        const driver = createSubagentFleetDriver({ ...port, abort(id) { stopped = true; return port.abort(id); }, spawn(args) {
          const task = port.spawn(args);
          return { ...task, done: settled(task.id, task.done, body, () => String(dirBytes(view.upper))).then(async result => {
            result = { ...result, ok: result.ok && registry.get(task.id)?.state === 'done' && !result.text.includes('[subagent incomplete') };
            const upperBytes = dirBytes(view.upper);
            const diskKb = upperBytes > 0 ? Math.max(1, Math.ceil(upperBytes / 1024)) : 0;
            const { commit, patch, excluded } = view.commitWithPatch(repo, baseSha, body.goal, batchCommitterName(body.workdir.run, body.goalId, body.goal));
            const goalId = input.cellId ?? (typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : id);
            let line = `CAPSULE_NO_CHANGE ${goalId} base=${baseSha}`;
            let branch: string | null = null;
            let patchBytes = 0;
            let ok = result.ok;
            if (commit) {
              patchBytes = Buffer.byteLength(patch, 'utf8');
              writeFileSync(join(root, 'patch.diff'), patch);
              const refusal = securityResultRefusal(repo, baseSha, commit, { commitOnly: true, mainUrl, policyPath: options.security4PolicyPath });
              if (refusal) throw Error(`${refusal} (commit ${commit})`);
              const policy = options.shipToHqPolicy ?? loadShipToHqPolicy(join(policiesDir(), 'worker-fleet.yaml'));
              const end = { state: result.ok && !stopped ? 'done' as const : 'blocked' as const, turns: 1, sessionId: task.id, reply: result.text, reason: 'overlay handoff' };
              const shipped = shipLocal({ id, goalId, goal: body.goal, baseSha, commit, policy,
                end, git: args => host.git(repo, args, undefined, { GIT_COMMITTER_NAME: batchCommitterName(body.workdir.run, body.goalId, body.goal) }) });
              if (!shipped.head) throw Error(shipped.line);
              line = shipped.line; branch = shipped.branch;
              if (!stopped && !isShipMode(options.shipToHqPolicy === null ? null : policy, options.env ?? process.env)) {
                const salvagePolicy = options.salvagePushPolicy === undefined ? loadSalvagePushPolicy(join(policiesDir(), 'worker-fleet.yaml')) : options.salvagePushPolicy;
                if (!salvagePolicy || !host.openDraftPr) throw Error('Overlay draft handoff unavailable; local commit retained');
                const pushed = salvagePush({ id, goalId, goal: body.goal, baseSha, commit, end, policy: salvagePolicy,
                  ops: { git: args => host.git(repo, args, undefined, { GIT_COMMITTER_NAME: batchCommitterName(body.workdir.run, body.goalId, body.goal) }), openDraftPr: pr => host.openDraftPr!(repo, pr) } });
                const saved = endAfterSalvage(end, pushed);
                branch = pushed.branch ?? branch;
                if (!pushed.prUrl) {
                  ok = false;
                  line = saved.reason;
                } else {
                  line = pushed.line;
                }
              }
            }
            if (!stopped) {
              fileFleetHandoff(body.workdir.body!.artifactsDir, baseSha, commit ?? baseSha, commit ? patch : '');
              const h = writeBodyHandoff(loadHeteroBodyContract(), { artifactsDir: body.workdir.body!.artifactsDir, node: id, endState: ok ? 'done' : 'blocked', stopReason: null, allowBlocked: true });
              if (!h.reference) { ok = false; line = h.line; }
              else handoffs.set(task.id, h.reference);
            }
            if (excluded.length) line += ` · excluded ${excluded.join('; ')}`;
            const outcome = { kind: 'capsule-workspace-outcome', id, goalId, level: workspace.level, outcome: commit ? 'committed' : 'no-change',
              commit, branch, diskKb, upperBytes, patchBytes, at: new Date().toISOString(), madeMs: { snapshot: snapshotMs, ...view.madeMs } };
            appendFileSync(join(run.stateRoot, 'capsule-workspace-outcomes.jsonl'), JSON.stringify(outcome) + '\n');
            emit({ kind: 'state', state: 'working', message: JSON.stringify(outcome) });
            store.port.exclusive(() => {
              const row = store.port.row!(root)!;
              if (commit) store.port.put({ ...row, head: commit } as typeof row);
              for (const mount of row.mounts) store.port.unmount(mount);
              store.port.put({ ...row, ...(commit ? { head: commit } : {}), mounts: [], state: 'harvested', ownerAlive: false, pid: undefined, upperBytes, diskKb } as typeof row);
            });
            await snapshot.release();
            return { ok, text: `started-from=${baseSha}\n${result.text}\n${line}` };
          }).finally(() => { store.close(); /* On failure, keep the snapshot lease and upper for GC salvage. */ }) };
        } });
        const spawned = await driver.spawn(input, driverPolicy, emit, fleetPolicy, onPid);
        light.set(spawned.ref, driver); return spawned;
      }
      if (workspace.level === 'L2a' || (workspace.level === 'L2b' && onLifecycle)) {
        const policy = fleetPolicy?.drivers['child-harness'];
        if (!policy) throw new Error('Subagent capsules require the shared child-harness lifecycle policy');
        return capsule.spawn({ ...input, params: { ...params, ...(input.cellId ? { goalId: input.cellId } : {}), workdir: { ...run, workspace } } }, policy, emit, fleetPolicy, onPid);
      }

      if (workspace.level === 'L2b') {
        const repo = run.repo;
        if (!repo) throw new Error('L2b subagent capsule requires a repository');
        const baseRef = typeof params.base === 'string' && params.base.trim() ? params.base.trim() : run.base.sha ?? run.base.ref ?? 'HEAD';
        const baseSha = host.git(repo, ['rev-parse', '--verify', `${baseRef}^{commit}`]).trim();
        const bodyId = randomUUID().slice(0, 12);
        const capsuleDir = join(run.stateRoot, 'capsule-ws', 'cow', bodyId);
        const snapshot = isolation.acquireSnapshot
          ? await isolation.acquireSnapshot(repo, baseSha, run.stateRoot, workspace)
          : await acquireFallbackSnapshot(repo, baseSha, run.stateRoot, host.git);
        let cow: CowWorkspace | null = null;
        try {
          cow = await materializeCowTree(snapshot.root, capsuleDir, { backend: isolation.cowBackend });
          const row = { ...workspace, goal: input.goal ?? '', root: cow.dir, backend: cow.backend };
          (isolation.record ?? (r => recordCapsuleWorkspace(run.stateRoot, r)))(row);
          emit({ kind: 'state', state: 'working', message: JSON.stringify({ kind: 'capsule-workspace', ...row }) });

          const bodyWorkdir = elanWorkdirBody({ ...run, workspace }, bodyId, { worktree: false });
          const verdict = validateElanWorkdirContract(bodyWorkdir, { scope: 'mission', policy: loadElanWorkdirPolicy() });
          if (!verdict.ok) throw new Error(JSON.stringify(verdict));
          materializeElanWorkdir(bodyWorkdir);

          if (!existsSync(join(cow.dir, 'node_modules'))
              && ['bun.lock', 'bun.lockb', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].some(n => existsSync(join(cow!.dir, n)))) {
            attachCapsuleDependencies(repo, cow.dir);
          }

          const controller = new AbortController();
          const bodyInput: CapsuleBodyInput = {
            goal: input.goal ?? '',
            workdir: bodyWorkdir,
            cwd: cow.dir,
            signal: controller.signal,
          };
          const rawOpts = agentOptions(bodyInput);
          const promotionRef: { value: PromotionOutcome | null } = { value: null };
          const guardedOpts: Omit<AgentSpawnOpts, 'prompt' | 'label'> = {
            ...rawOpts,
            cwd: cow.dir,
            dispatchTool: rawOpts.dispatchTool
              ? async (name, args, signal) => {
                  const reason = l2bPromotionReason(name, args);
                  if (reason) {
                    promotionRef.value = { from: 'L2b', to: 'L3', reason, attemptBurned: false };
                    controller.abort(new Error(`workspace-promotion-needed:${reason}`));
                    return { code: 'workspace-promotion-needed', from: 'L2b', to: 'L3', reason };
                  }
                  const out = await rawOpts.dispatchTool!(name, args, signal);
                  if (out && typeof out === 'object' && (out as { code?: unknown }).code === 'workspace-promotion-needed') {
                    const r = String((out as { reason?: unknown }).reason ?? 'service-start');
                    promotionRef.value = { from: 'L2b', to: 'L3', reason: r, attemptBurned: false };
                    controller.abort(new Error(`workspace-promotion-needed:${r}`));
                  }
                  return out;
                }
              : undefined,
          };

          const port = agentRegistrySubagentPort(registry, guardedOpts);
          const agentRun = port.spawn({
            goal: buildWorkerBrief(input, resolveBriefPolicy(fleetPolicy, options.policyPath)),
            label: bodyId,
            owner: input.owner,
          });
          onPid?.(process.pid);
          const onAbort = () => { port.abort(agentRun.id); };
          controller.signal.addEventListener('abort', onAbort, { once: true });

          const policyPath = options.policyPath ?? workerFleetPolicyPath();
          const batchPolicy = loadFleetBatchPolicy(policyPath);
          const salvagePolicy = options.salvagePushPolicy !== undefined
            ? options.salvagePushPolicy
            : loadSalvagePushPolicy(policyPath);
          const shipPolicy = options.shipToHqPolicy !== undefined
            ? options.shipToHqPolicy
            : loadShipToHqPolicy(policyPath);
          const ship = shipPolicy ? isShipMode(shipPolicy, options.env ?? process.env) : false;

          const done = (async () => {
            try {
              const rawAgentRes = await agentRun.done;
              const task = registry.get(agentRun.id);
              const promotionNeeded = promotionRef.value;
              if (promotionNeeded) {
                emit({ kind: 'state', state: 'working', message: JSON.stringify({ kind: 'capsule-promotion', ...promotionNeeded }) });
                return {
                  ok: false,
                  summary: `promotion-needed ${promotionNeeded.from}->${promotionNeeded.to} (${promotionNeeded.reason}; attempt not burned)`,
                  tail: rawAgentRes.text,
                  promotion: promotionNeeded,
                };
              }
              const l2bClaimBody: Claimed = { goal: bodyInput.goal, cwd: repo, workdir: bodyWorkdir, signal: controller.signal };
              const agentRes = await settled(agentRun.id, Promise.resolve(rawAgentRes), l2bClaimBody, () => {
                const c = diffCowTree(snapshot.root, cow!.dir);
                return `${c.added.length}:${c.modified.length}:${c.deleted.length}`;
              });
              const end = childHarnessEndLine(agentRes.text);
              const aborted = controller.signal.aborted;
              const ok = agentRes.ok && end?.state !== 'blocked' && task?.state === 'done' && !aborted && !agentRes.text.includes('[subagent incomplete');
              if (!ok) {
                return { ok: false, summary: agentRes.text || 'subagent incomplete or aborted', tail: agentRes.text };
              }

              const changes = committableChanges(repo, cow!.dir, diffCowTree(snapshot.root, cow!.dir));
              if (changes.leftOut.length) emit({ kind: 'state', state: 'working', message: JSON.stringify({ kind: 'left-out-of-the-commit', files: changes.leftOut.length, first: changes.leftOut.slice(0, 5) }) });
              const changedFiles = [...changes.added, ...changes.modified, ...changes.deleted];
              const explicitTests = Array.isArray(params.testFiles) ? params.testFiles.map(String) : [];
              const { testFiles, tsFiles } = collectCowVerificationTargets(cow!.dir, changes, explicitTests);

              let testOut = '';
              let tscOut = '';
              if (testFiles.length > 0 || tsFiles.length > 0) {
                const maxWaitMs = isolation.testSlotWaitMs?.maxWaitMs ?? ((batchPolicy.slotWait?.maxMin ?? 20) * 60_000);
                const pollMs = isolation.testSlotWaitMs?.pollMs ?? ((batchPolicy.slotWait?.remeasureSec ?? 60) * 1000);
                const releaseSlot = await testSlotGate.acquire({
                  testPeakMb: isolation.testPeakMb ?? batchPolicy.testPeakMb,
                  osReserveMb: batchPolicy.osReserveMb,
                  measureHost: isolation.measureHost ?? liveBatchHost,
                  maxWaitMs,
                  pollMs,
                  signal: controller.signal,
                  onWait: info => {
                    emit({ kind: 'state', state: 'working', message: JSON.stringify({ kind: 'test-slot-wait', ...info }) });
                  },
                });
                try {
                  const testRes = await runChangedBunTests(cow!.dir, testFiles, controller.signal);
                  testOut = testRes.output;
                  if (!testRes.ok) {
                    return { ok: false, summary: `L2b tests failed (${testRes.command}): ${testRes.output.slice(-400)}`, tail: testRes.output };
                  }
                  const tscRes = await runChangedTypecheck(cow!.dir, tsFiles, controller.signal);
                  tscOut = tscRes.output;
                  if (!tscRes.ok) {
                    return { ok: false, summary: `L2b typecheck failed (${tscRes.command}): ${tscRes.output.slice(-400)}`, tail: tscRes.output };
                  }
                } finally {
                  releaseSlot();
                }
              }

              let commit: string | undefined;
              let branch: string | undefined;
              let outputPr: string | undefined;
              if (changedFiles.length > 0) {
                const targetBranch = typeof params.branch === 'string' && params.branch.trim()
                  ? params.branch.trim()
                  : `${shipPolicy?.branchPrefix ?? 'capsule/'}${bodyId}`;
                const goalLine = (input.goal ?? 'L2b subagent make').split('\n')[0]!.slice(0, 72);
                const commitMsg = typeof params.commitMessage === 'string' && params.commitMessage.trim()
                  ? params.commitMessage.trim()
                  : `feat(subagent): ${goalLine}`;
                const committed = commitCowPlumbing({
                  repo,
                  baseSha,
                  branch: targetBranch,
                  cowDir: cow!.dir,
                  changes,
                  message: commitMsg,
                });
                let mainUrl: string | undefined;
                try { mainUrl = remoteFrom(repo, host.git(repo, ['remote', 'get-url', 'origin']).trim()); } catch { /* no main: count every change */ }
                const refusal = securityResultRefusal(repo, baseSha, committed.commit, { commitOnly: true, mainUrl, policyPath: options.security4PolicyPath });
                if (refusal) throw Error(`${refusal} (commit ${committed.commit})`);
                commit = committed.commit;
                branch = committed.branch;

                writeFileSync(join(bodyWorkdir.body!.artifactsDir, 'cow-make-receipt.json'), JSON.stringify({
                  backend: cow!.backend,
                  baseSha,
                  branch,
                  commit,
                  changedFiles,
                  testFiles,
                  tsFiles,
                  testsOk: true,
                  typecheckOk: true,
                }, null, 2));

                if (!ship && salvagePolicy && host.openDraftPr && params.noPr !== true) {
                  let hasRemote = false;
                  try { host.git(repo, ['remote', 'get-url', salvagePolicy.remote]); hasRemote = true; } catch { /* local-only repo */ }
                  if (hasRemote) {
                    host.git(repo, ['push', '-u', salvagePolicy.remote, `refs/heads/${branch}:${branch}`]);
                    outputPr = host.openDraftPr(repo, {
                      head: branch,
                      base: baseRef,
                      title: goalLine,
                      body: `L2b CoW commit ${commit.slice(0, 12)} (${cow!.backend}); tests: ${testFiles.join(', ') || 'none'}; tsc: ${tsFiles.join(', ') || 'none'}.`,
                    });
                  }
                }
              }

              const goalId = typeof params.goalId === 'string' && params.goalId.trim() ? params.goalId.trim() : `capsule-${bodyId}`;
              const shipLine = !ship ? '' : branch && commit ? `\nCAPSULE_SHIP ${goalId} branch=${branch} head=${commit}${environment.ELANOUS_REPAIR_HEAD ? ` original=${baseSha}` : ''}` : `\nCAPSULE_NO_CHANGE ${goalId} base=${baseSha}`;
              // The reader gets the body's own words too: what it says is still open, or why it changed nothing.
              const summary = `started-from=${baseSha}\n${agentRes.text}\n` + [
                commit ? `L2b CoW (${cow!.backend}) committed ${commit.slice(0, 12)} on ${branch}` : `L2b CoW (${cow!.backend}) complete (no changes)`,
                testFiles.length ? `tests GREEN (${testFiles.length})` : '',
                tsFiles.length ? `tsc GREEN (${tsFiles.length})` : '',
                outputPr ?? '',
              ].filter(Boolean).join(' · ') + shipLine;
              return { ok: true, summary, tail: [agentRes.text, testOut, tscOut].filter(Boolean).join('\n'), ...(outputPr ? { outputPr } : {}), ...(commit ? { commit } : {}), ...(branch ? { branch } : {}) };
            } catch (error) {
              return { ok: false, summary: error instanceof Error ? error.message : String(error), tail: '' };
            } finally {
              await endBodyShells(bodyInput.cwd && existsSync(bodyInput.cwd) ? realpathSync(bodyInput.cwd) : bodyInput.cwd);
              controller.signal.removeEventListener('abort', onAbort);
            }
          })();

          const stateEntry: L2bRunState = {
            id: bodyId,
            registryId: `sub:${bodyId}`,
            controller,
            cow,
            workdir: bodyWorkdir,
            snapshot,
            steer: text => port.steer(agentRun.id, text, 'fleet'),
            abort: () => controller.abort(new Error('stopped')),
            done: done.then(res => {
              stateEntry.result = res;
              emit({ kind: 'result', ok: res.ok, summary: res.summary });
              return res;
            }),
            result: null,
            released: false,
          };
          l2bRuns.set(bodyId, stateEntry);
          return { ref: bodyId, registryId: `sub:${bodyId}`, adopt: false };
        } catch (error) {
          if (cow) await cow.cleanup().catch(() => {});
          await snapshot.release();
          throw error;
        }
      }

      const lightBase = workspace.level === 'L1' ? host.git(run.repo!, ['rev-parse', '--verify', `${run.base.sha ?? run.base.ref}^{commit}`]).trim() : null;
      const snapshot = workspace.level === 'L1' ? await (isolation.acquireSnapshot?.(run.repo!, lightBase!, run.stateRoot, workspace)
        ?? Promise.reject(new Error(JSON.stringify({ code: 'snapshot-port-unavailable', ...workspace })))) : null;
      let released = false;
      const release = async () => { if (!released) { released = true; await snapshot?.release(); } };
      try {
        const body = { goal: input.goal ?? '', ...((input.cellId || (typeof params.goalId === 'string' && params.goalId)) ? { goalId: input.cellId || String(params.goalId) } : {}), workdir: elanWorkdirBody({ ...run, workspace }, randomUUID(), { worktree: false }),
          cwd: snapshot?.root ?? '', signal: new AbortController().signal };
        const verdict = validateElanWorkdirContract(body.workdir, { scope: 'mission', policy: loadElanWorkdirPolicy(),
          ...(body.workdir.env.ELANOUS_BRAIN_RELAY_TOKEN?.startsWith('ebp_') ? { extraEnv: ['ELANOUS_BRAIN_RELAY_TOKEN'] } : {}) });
        if (!verdict.ok) throw new Error(JSON.stringify(verdict));
        let overReach = 0;
        const refusedTools: string[] = [];
        const writeToolCalls = 0;
        const base = isolationCatalog({ ...agentOptions(body), cwd: body.cwd || undefined }, workspace, body.cwd, {
          onRefusal(info) {
            overReach++;
            refusedTools.push(info.tool);
            recordRow({ ...workspace, goal: input.goal ?? '', root: null, kind: 'tool-refused', overReach: true, tool: info.tool, line: info.line });
            emit({ kind: 'output', stream: 'stderr', text: info.line });
          },
        });
        const port = agentRegistrySubagentPort(registry, base);
        // The capsule already owns the pinned pool lease. Bind the review consumer to
        // that same tree, not to the mutable checkout or a second snapshot build.
        const review = workspace.level === 'L1' && params.verb === 'verify' && params.staticReview === undefined
          ? await prepareStaticReview({ verb: 'verify', targetSha: lightBase! }, {
            async acquire(targetSha) {
              return { targetSha, readOnly: true as const, sharedHit: snapshot?.snapshotHit ?? null,
                async readGit(operation, path) {
                  const value = runSnapshotTool(snapshot!.root, operation === 'tree' ? 'Glob' : 'Read',
                    operation === 'tree' ? { pattern: '**/*' } : { file_path: path });
                  if (value === null || value.startsWith('search failed:')) throw new Error('Snapshot read failed');
                  return value;
                },
                async release() { /* The capsule releases its lease after the outcome is filed. */ },
              };
            },
          }, row => {
            emit({ kind: 'output', stream: 'stdout', text: JSON.stringify(row) });
            mkdirSync(body.workdir.body!.artifactsDir, { recursive: true });
            appendFileSync(join(body.workdir.body!.artifactsDir, 'review.events.jsonl'), JSON.stringify(row) + '\n');
            if (row.event === 'review.receipt') {
              writeFileSync(join(body.workdir.body!.artifactsDir, 'review.receipt.json'), JSON.stringify(row) + '\n');
            }
          }) : undefined;
        const driver = createSubagentFleetDriver({ ...port, spawn(args) {
          const task = port.spawn(review ? { ...args, staticReview: review,
            goal: `${args.goal}\nReview the pinned snapshot using SnapshotRead. Return only JSON {"verdict":"pass"|"fail","findings":[string]}.` } : args);
          const first = review ? task.done.then(r => review.finish(r.ok && registry.get(task.id)?.state === 'done', r.text)).finally(() => review.release())
            : settled(task.id, task.done, body, () => '');
          const done = first.then(async r => {
            if (!r.ok || params.verb !== 'watch') return r;
            const watch = await runSubagentWatchUnit({
              runId: task.id,
              bodyId: body.workdir.body!.id,
              stateRoot: run.stateRoot,
              artifactsDir: body.workdir.body!.artifactsDir,
              goal: input.goal ?? '',
              context: isRecord(params.context) ? params.context : {},
              prior: isRecord(params.prior) ? params.prior : {},
              overReach,
              refusedTools: [...refusedTools],
              writeToolCalls,
              brain: observedBrain(registry.get(task.id), base),
              agentText: r.text,
            });
            recordRow({ ...workspace, goal: input.goal ?? '', root: null, kind: 'watch',
              runId: watch.runId, ...(watch.receipt ? { receipt: watch.receipt } : {}), overReach, writeToolCalls });
            emit({ kind: 'output', stream: 'stdout', text: JSON.stringify({
              kind: 'watch', verb: 'watch', level: workspace.level, runId: watch.runId,
              receipt: watch.receipt, overReach, writeToolCalls,
            }) });
            return watch.ok ? r : { ok: false, text: watch.reason ?? 'verb watch failed' };
          }).then(result => {
            // The fleet records the answer in the body's private artifact directory;
            // the read-only body itself is not granted a writable workspace.
            const dir = body.workdir.body!.artifactsDir;
            mkdirSync(dir, { recursive: true });
            const outcomePath = join(dir, 'subagent-outcome.json');
            writeFileSync(outcomePath, JSON.stringify({
              level: workspace.level, ok: result.ok, text: result.text,
            }) + '\n');
            emit({ kind: 'state', state: 'working', message: JSON.stringify({ kind: 'subagent-outcome', path: outcomePath, level: workspace.level }) });
            return lightBase ? { ...result, text: `started-from=${lightBase}\n${result.text}` } : result;
          }).finally(release);
          return { ...task, done };
        } });
        const spawned = await driver.spawn(input, driverPolicy, emit, fleetPolicy, onPid);
        light.set(spawned.ref, driver);
        return spawned;
      } catch (error) { await release(); throw error; }
    },
    handoff: (ref: string) => handoffs.get(ref) ?? capsule.handoff?.(ref) ?? null,
    async collect(ref, policy, state): Promise<FleetDriverCollect> {
      const l2b = l2bRuns.get(ref);
      if (l2b) {
        if (!l2b.result) return {};
        const r = l2b.result;
        return {
          tail: screenTail(r.tail, policy.collectTailLines),
          result: {
            ok: r.ok,
            summary: r.summary,
            ...(r.outputPr ? { outputPr: r.outputPr } : {}),
            ...(r.promotion ? { promotion: r.promotion } : {}),
          },
        };
      }
      return (light.get(ref) ?? capsule).collect(ref, policy, state);
    },

    async cleanup(ref, policy): Promise<FleetCleanup> {
      const l2b = l2bRuns.get(ref);
      if (l2b) {
        await releaseSnapshot(l2b);
        const r = l2b.result;
        const ended: 'done' | 'stopped' | 'failed' = r?.ok ? 'done' : l2b.controller.signal.aborted && !r?.promotion ? 'stopped' : 'failed';
        if (!r?.promotion && elanWorkdirCleanupVerdict(l2b.workdir, ended) === 'keep') {
          const now = (options.now ?? (() => new Date()))();
          const reason = `kept for autopsy (L2b failed: ${(r?.summary ?? 'unknown').slice(0, 120)}) · swept after ${l2b.workdir.cleanup.autopsyMaxAgeH}h`;
          const expiresAt = new Date(now.getTime() + l2b.workdir.cleanup.autopsyMaxAgeH * 3_600_000).toISOString();
          try {
            const salvageDir = l2b.workdir.salvageRoot ? join(l2b.workdir.salvageRoot, l2b.id) : join(l2b.cow.root, 'salvage');
            writeElanAutopsyMarker(salvageDir, {
              worktree: l2b.cow.dir, repo: l2b.workdir.repo ?? '', keptAt: now.toISOString(), reason, maxAgeH: l2b.workdir.cleanup.autopsyMaxAgeH,
            });
            return { salvaged: [], removed: [], left: [], kept: [{ path: l2b.cow.dir, reason, expiresAt }] };
          } catch { /* fall through to removal if marker fails */ }
        }
        try {
          await l2b.cow.cleanup();
          return { salvaged: r?.commit && r?.branch ? [`${r.branch}@${r.commit}`] : [], removed: [l2b.cow.dir], left: [] };
        } catch (error) {
          return { salvaged: [], removed: [], left: [{ path: l2b.cow.dir, reason: error instanceof Error ? error.message : String(error) }] };
        }
      }
      // A light body owns no writable workspace, so it has nothing for the child-harness lifecycle to salvage or remove.
      return light.has(ref) ? { salvaged: [], removed: [], left: [] } : capsule.cleanup!(ref, policy);
    },

    async stop(ref, reason) {
      const l2b = l2bRuns.get(ref);
      if (l2b) {
        l2b.controller.abort(new Error(reason));
        await l2b.done;
        return `subagent ${ref} stopped: ${reason}`;
      }
      return (light.get(ref) ?? capsule).stop(ref, reason);
    },

    steer(ref, text) {
      const l2b = l2bRuns.get(ref);
      if (l2b) return Promise.resolve(l2b.steer(text));
      return (light.get(ref) ?? capsule).steer!(ref, text);
    },
    // Every body thinks in this process, the L2b worktree body too: only its tools (git, tests) have their own pid.
    rss: async (ref) => l2bRuns.has(ref) ? process.memoryUsage().rss : (await (light.get(ref) ?? capsule).rss!(ref)) ?? process.memoryUsage().rss,
  };
}

/** `shared`: this process holds several subagents at once, so their folder work leaves the event loop.
 *  Live binding shares the CLI tool implementation; tool code remains owned by SUBAGENT-BODY-TOOLS. */
export async function liveSubagentCapsuleFleetDriver(shared = false): Promise<FleetDriver> {
  return liveDriver(shared ? await import('./residence-hands.js').then(m => m.createResidenceHands(m.loadResidenceHands())) : undefined);
}

/** `env` is one run's own body environment: a residence serves many batches, so it names each run's instead of its own. */
export async function liveDriver(hands?: ReturnType<typeof createResidenceHands>, registry = new AgentRegistry(), env?: NodeJS.ProcessEnv): Promise<FleetDriver> {
  return createSubagentCapsuleFleetDriver(registry, await liveCapsuleAgentOptions(), realChildHarnessHost, env ? { env } : {}, { askDoctor: askDoctorHere(), acquireSnapshot: (repo, base, state, workspace) => acquireLiveSnapshot(repo, base, 'fleet-subagent', state, undefined, workspace) }, hands);
}

/** What a live subagent body is given: the CLI's tools for its folder, and the brain its goal asked for. */
export async function liveCapsuleAgentOptions(decorateTools?: typeof import('../core-turn/configured-web-search.js').withConfiguredWebSearch): Promise<CapsuleAgentOptions> {
  const { buildCliAgentTools, withConfiguredWebSearch } = await import('../cli/agent-cli.js');
  const { buildSharedAppTools } = await import('../agent/shared-app-tools.js');
  const { reloadUserConfig } = await import('../user-config.js');
  const { capsuleGitMetadataDirs, capsuleHookDirs } = await import('./capsule-pre-push.js');
  const { closedLogin } = await import('../kit/capsule-login/index.js');
  const cfg = reloadUserConfig();
  return body => {
    // macOS sandbox write rules match the physical workspace, not a symlink such as /tmp.
    const cwd = body.cwd && existsSync(body.cwd) ? realpathSync(body.cwd) : body.cwd;
    const committerName = batchCommitterName(body.workdir.run, body.goalId, body.goal);
    const login = body.workdir.body && body.workdir.workspace?.level !== 'L0' ? closedLogin(join(body.workdir.body.scratchDir ?? body.workdir.body.artifactsDir, 'no-github-login')) : undefined;
    const capsule = body.workdir.workspace?.level.startsWith('L2')
      ? {
          committerName,
          artifactsDir: body.workdir.body?.artifactsDir,
          scratchDir: body.workdir.body?.scratchDir,
          hookDirs: capsuleHookDirs(body.cwd),
          gitMetadataDirs: capsuleGitMetadataDirs(body.cwd),
          login,
        }
      : undefined;
    const all = (decorateTools ?? withConfiguredWebSearch)(buildCliAgentTools(cfg, undefined, cwd || undefined, undefined, undefined, capsule), 'agent');
    const built = body.workdir.workspace?.level === 'L0' ? buildSharedAppTools(cfg) : capsuleTools(body.workdir.workspace?.level ?? 'L0', cwd, all,
      body.overlay && buildCliAgentTools(cfg, undefined, cwd, undefined, body.overlay, capsule), committerName, capsule ?? { login }, toolsNamedBy(body.goal));
    const { model, provider } = askedBrain(body.workdir.env);
    return {
      ...(provider ? { provider } : {}),
      // Without this the model family's chat budget applies (20 rounds for GLM), which ends a code cell while it still reads.
      maxTurns: loadWorkerCapabilityPolicy().subagent.defaultMaxTurns,
      definition: { name: 'fleet-subagent', ...(model ? { model } : {}), tools: built.specs.map(t => t.name),
        systemPrompt: !body.workdir.body!.worktree && body.workdir.workspace?.level !== 'L2b'
          ? 'Analyze the assigned goal with the available tools and return your findings in your reply.'
          : `Complete the assigned capsule goal in ${body.cwd}. Write deliverable artifacts to ${body.workdir.body!.artifactsDir}. The fleet owns salvage and handoff: commit your work and never push. There is no GitHub login in here, so \`gh\` and a \`git fetch\` from GitHub fail; the checkout already starts from the main of the launch.` },
      tools: [...built.specs], dispatchTool: (name, args) => built.dispatch(name, args, { signal: body.signal }),
    };
  };
}
