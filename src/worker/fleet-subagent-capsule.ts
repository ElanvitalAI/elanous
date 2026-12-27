import { policiesDir } from '../kit/ops-values/reader.js';
import { endAfterSalvage, salvagePush, loadSalvagePushPolicy } from './capsule-salvage-push.js';
import { join } from 'node:path';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { CapsuleView } from './capsule-workspace-view.js';
import { batchCommitterName } from './fleet-child-harness-worktree.js';
import { openWorkspaceStore } from './capsule-workspace-store.js';
import { remoteFrom, securityResultRefusal } from './capsule-security-result.js';
import { shipLocal, loadShipToHqPolicy, isShipMode } from './capsule-ship-to-hq.js';
// FLEET-SUBAGENT-CAPSULE-PATH: one process owns the registry; each agent gets the capsule's own checkout and artifacts.
// Observation: fleet lifecycle/result events. Decision: the body result plus the shared artifact check.
// Recovery: abort the agent, then use the same salvage/ship/handoff/cleanup sequence as a child harness.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createSubagentFleetDriver } from './fleet-subagent.js';
import { prepareStaticReview } from './subagent-static-review.js';
import { runSnapshotTool } from './capsule-snapshot-tools.js';
import { elanWorkdirBody, loadElanWorkdirPolicy, validateElanWorkdirContract, resolveCurrentElanWorkdir } from './workdir-contract.js';
import { isolationCatalog, isolationLedgerReader, isolationTags, recordCapsuleWorkspace, resolveCapsuleIsolation, validateSubagentWorkspace, type IsolationPorts } from './capsule-isolation.js';
import { acquireLiveSnapshot } from './capsule-snapshot-live.js';
import { loadWorkerCapabilityPolicy } from './capability-policy.js';
import { AgentRegistry, collectAgentText } from '../agent/registry.js';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { AgentSpawnOpts, AgentTask } from '../agent/types.js';
import type { SubagentDelivery } from '../agent/graph-body.js';
import { agentRegistrySubagentPort } from './fleet-subagent.js';
import { runGraph } from '../graph-runner/runner.js';
import { writeVerbUnitReceipt } from './child-work-graph.js';
import { watchUnitOutput } from '../../scripts/graph-units/verbs/watch.js';
import {
  createChildHarnessFleetDriver, realChildHarnessHost,
  type CapsuleBodyInput, type ChildHarnessDriverOptions, type ChildHarnessHost,
} from './fleet-child-harness.js';
import { attachCapsuleDependencies } from './capsule-dependencies.js';
import { askedBrain, rideBrain } from './fleet-capsule-brain.js';
import { liveRelay, RELAY_ENV } from './subagent-relay-live.js';
import { handoverRecorder } from './handover-note.js';
import { subagentContextState } from '../agent/context.js';
import { capsuleTools, endBodyShells } from './capsule-tools.js';
import { freshCapsuleMain } from './fleet-child-harness-worktree.js';
import { relaySubagentPort } from './subagent-relay.js';
import { askDoctorHere, onceBeforeBlocked } from './ask-doctor.js';
import { GAVE_UP } from './open-rows.js';
import { askBudget, blockedEvidence, blockedInOwnWords, FLEET_STEP, folderMark, judgeBlockedClaim, type BlockedVerdict } from './blocked-claim.js';
import { bodyNeedsCheckout, loadChildHarnessEngineSettings } from './child-harness-graph.js';
import { childHarnessEndLine, loadChildHarnessContinueSettings } from './child-harness-continue.js';
import type { FleetDriver } from './fleet.js';
import type { createResidenceHands, RunCapsuleBody } from './residence-hands.js';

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

function dirBytes(path: string): number {
  if (!existsSync(path)) return 0;
  const s = lstatSync(path);
  if (!s.isDirectory()) return s.size;
  return readdirSync(path).reduce((sum, name) => sum + dirBytes(join(path, name)), 0);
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
    const record = handoverRecorder(body.workdir.body!.artifactsDir, () => subagentContextState(registry.get(live())?.messages ?? []));
    // One count of asks for the graph's ARG repair and the loop below, so the two never multiply.
    let checking = !body.repair;
    // BLOCKED-NEEDS-EVIDENCE: a blocked line ends the body only with evidence, and asks are counted while nothing changes in the folder.
    const asks = askBudget(body.continues ?? 0, () => folderMark(body.cwd, args => host.git(body.cwd, args)), body.most), judge = claimJudge(body);
    let claim = null as BlockedVerdict | null, gaveUp = false;
    const delivery: SubagentDelivery = {
      open: () => checking,
      gap: async text => {
        const missing = await body.unfinished?.(text) ?? null;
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
      return call ? { ...o, async dispatchTool(name: string, args: Record<string, unknown>, stop?: AbortSignal) { const result = await call(name, args, stop); record(name, args, result); return result; } } : o;
    };
    const relay = !body.repair && body.workdir.repo && (options.env ?? process.env)[RELAY_ENV] === '1' ? liveRelay({ registry, goal: body.goal, cell: body.workdir.body!.id, workspace: body.cwd,
      base: host.git(body.cwd, ['rev-parse', 'HEAD']).trim(), stateRoot: body.workdir.stateRoot, git: args => host.git(body.cwd, args),
      options: signal => optionsOf(AbortSignal.any([body.signal, signal])) }) : null;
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
      // A model may end its turn before the delivery exists. The same session is asked to finish, as the child harness does.
      let gap = checking ? await delivery.gap(result.text) : null;
      while (gap && result.ok && registry.canResume(live()) && delivery.take()) {
        result = await ask(live(), delivery.ask(gap));
        gap = await delivery.gap(result.text);
      }
      if (!checking) claim = await judge(result.text, 0, false);
      const turns = 1 + asks.asked;
      const task = registry.get(live());
      const end = childHarnessEndLine(result.text);
      const fleetStep = checking && gap === null && end?.state === 'blocked' && FLEET_STEP.test(end.text);
      const ok = result.ok && !gaveUp && (end?.state !== 'blocked' || fleetStep) && task?.state === 'done' && !body.signal.aborted
        && !result.text.includes('[subagent incomplete');
      const incomplete = result.text.match(/\[subagent incomplete\s*·\s*reason:\s*([^\]\n·]+)/)?.[1]?.trim();
      const cause = body.signal.aborted ? 'fleet stopped it' : task?.error || (!result.ok ? result.text : '') || incomplete;
      const reason = ok ? 'subagent completed' : gaveUp && !claim?.accept && end?.state !== 'blocked' ? gap! : end?.state === 'blocked' ? claim?.accept ? `the body is blocked on ${claim.kind}: ${claim.evidence}` : claim && asks.asked ? `the body gave up with work left: ${end.text}` : `the body ended blocked: ${end.text}`
        : `subagent incomplete or aborted${cause ? `: ${cause}` : ''}`;
      return { state: ok ? 'done' : 'blocked', turns, sessionId: live(), ...(task?.answeredBy?.length ? { brains: task.answeredBy } : {}),
        reply: started ? `started-from=${started}\n${result.text}` : result.text, reason: redactSecretText(reason).replace(/\s+/g, ' ').trim().slice(0, 300) };
    } finally { await endBodyShells(body.cwd); checking = false; body.signal.removeEventListener('abort', abort); }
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
      const row = { ...workspace, goal: input.goal ?? '', root: null as string | null };
      recordRow(row);
      emit({ kind: 'state', state: 'working', message: JSON.stringify({ kind: 'capsule-workspace', ...row }) });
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
            const { commit, patch } = view.commitWithPatch(repo, baseSha, body.goal, batchCommitterName(body.workdir.run, body.goalId, body.goal));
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
      if (workspace.level === 'L2a' || workspace.level === 'L2b') {
        const policy = fleetPolicy?.drivers['child-harness'];
        if (!policy) throw new Error('Subagent capsules require the shared child-harness lifecycle policy');
        return capsule.spawn({ ...input, params: { ...params, ...(input.cellId ? { goalId: input.cellId } : {}), workdir: { ...run, workspace } } }, policy, emit, fleetPolicy, onPid);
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
    collect: (ref, policy, state) => (light.get(ref) ?? capsule).collect(ref, policy, state),
    // A light body owns no writable workspace, so it has nothing for the child-harness lifecycle to salvage or remove.
    cleanup: async (ref, policy) => light.has(ref) ? { salvaged: [], removed: [], left: [] } : capsule.cleanup!(ref, policy),
    stop: (ref, reason) => (light.get(ref) ?? capsule).stop(ref, reason),
    steer: (ref, text) => (light.get(ref) ?? capsule).steer!(ref, text),
    // Every body thinks in this process, the L2b worktree body too: only its tools (git, tests) have their own pid.
    rss: async (ref) => (await (light.get(ref) ?? capsule).rss!(ref)) ?? process.memoryUsage().rss,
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
export async function liveCapsuleAgentOptions(): Promise<CapsuleAgentOptions> {
  const { buildCliAgentTools, withConfiguredWebSearch } = await import('../cli/agent-cli.js');
  const { buildSharedAppTools } = await import('../agent/shared-app-tools.js');
  const { reloadUserConfig } = await import('../user-config.js');
  const { capsuleGitMetadataDirs, capsuleHookDirs } = await import('./capsule-pre-push.js');
  const cfg = reloadUserConfig();
  return body => {
    const committerName = batchCommitterName(body.workdir.run, body.goalId, body.goal);
    const capsule = body.workdir.workspace?.level.startsWith('L2')
      ? {
          committerName,
          artifactsDir: body.workdir.body?.artifactsDir,
          scratchDir: body.workdir.body?.scratchDir,
          hookDirs: capsuleHookDirs(body.cwd),
          gitMetadataDirs: capsuleGitMetadataDirs(body.cwd),
        }
      : undefined;
    const all = withConfiguredWebSearch(buildCliAgentTools(cfg, undefined, body.cwd || undefined, undefined, undefined, capsule), 'agent');
    const built = body.workdir.workspace?.level === 'L0' ? buildSharedAppTools(cfg) : capsuleTools(body.workdir.workspace?.level ?? 'L0', body.cwd, all,
      body.overlay && buildCliAgentTools(cfg, undefined, body.cwd, undefined, body.overlay, capsule), committerName);
    const { model, provider } = askedBrain(body.workdir.env);
    return {
      ...(provider ? { provider } : {}),
      // Without this the model family's chat budget applies (20 rounds for GLM), which ends a code cell while it still reads.
      maxTurns: loadWorkerCapabilityPolicy().subagent.defaultMaxTurns,
      definition: { name: 'fleet-subagent', ...(model ? { model } : {}), tools: built.specs.map(t => t.name),
        systemPrompt: !body.workdir.body!.worktree
          ? 'Analyze the assigned goal with the available tools and return your findings in your reply.'
          : `Complete the assigned capsule goal in ${body.cwd}. Write deliverable artifacts to ${body.workdir.body!.artifactsDir}. The fleet owns salvage and handoff.` },
      tools: [...built.specs], dispatchTool: (name, args) => built.dispatch(name, args, { signal: body.signal }),
    };
  };
}
