import { policiesDir } from '../kit/ops-values/reader.js';
import { salvagePush, loadSalvagePushPolicy } from './capsule-salvage-push.js';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { CapsuleView } from './capsule-workspace-view.js';
import { openWorkspaceStore } from './capsule-workspace-store.js';
import { securityResultRefusal } from './capsule-security-result.js';
import { shipLocal, loadShipToHqPolicy, isShipMode } from './capsule-ship-to-hq.js';
// FLEET-SUBAGENT-CAPSULE-PATH: one process owns the registry; each agent gets the capsule's own checkout and artifacts.
// Observation: fleet lifecycle/result events. Decision: the body result plus the shared artifact check.
// Recovery: abort the agent, then use the same salvage/ship/handoff/cleanup sequence as a child harness.
import { randomUUID } from 'node:crypto';
import { createSubagentFleetDriver } from './fleet-subagent.js';
import { elanWorkdirBody, loadElanWorkdirPolicy, validateElanWorkdirContract, resolveCurrentElanWorkdir } from './workdir-contract.js';
import { isolationCatalog, isolationLedgerReader, isolationTags, recordCapsuleWorkspace, resolveCapsuleIsolation, validateSubagentWorkspace, type IsolationPorts } from './capsule-isolation.js';
import { acquireLiveSnapshot } from './capsule-snapshot-live.js';
import { loadWorkerCapabilityPolicy } from './capability-policy.js';
import { AgentRegistry, collectAgentText } from '../agent/registry.js';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { AgentSpawnOpts } from '../agent/types.js';
import type { SubagentDelivery } from '../agent/graph-body.js';
import { agentRegistrySubagentPort } from './fleet-subagent.js';
import {
  createChildHarnessFleetDriver, realChildHarnessHost,
  type CapsuleBodyInput, type ChildHarnessDriverOptions, type ChildHarnessHost,
} from './fleet-child-harness.js';
import { attachCapsuleDependencies } from './capsule-dependencies.js';
import { askedBrain, rideBrain } from './fleet-capsule-brain.js';
import { liveRelay, RELAY_ENV } from './subagent-relay-live.js';
import { relaySubagentPort } from './subagent-relay.js';
import { childHarnessEndLine } from './child-harness-continue.js';
import type { FleetDriver } from './fleet.js';
import type { createResidenceHands, RunCapsuleBody } from './residence-hands.js';

export type CapsuleAgentOptions = (body: CapsuleBodyInput) => Omit<AgentSpawnOpts, 'prompt' | 'label'>;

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
  const runBody: RunCapsuleBody = async body => {
    const workspace = body.workdir.workspace!;
    validateSubagentWorkspace(workspace, () => undefined);
    if (body.workdir.repo && !hands) attachCapsuleDependencies(body.workdir.repo, body.cwd);
    const ask = (id: string, text: string) => collectAgentText(registry.resume(id, text).events)
      .then(reply => ({ ok: true, text: reply }), (error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : String(error) }));
    if (body.repair && !registry.canResume(body.repair.sessionId)) return { state: 'blocked', turns: 0, sessionId: body.repair.sessionId, reply: '', reason: 'the session is gone' };
    // One count of asks for the graph's ARG repair and the loop below, so the two never multiply.
    let asked = 0, checking = !!body.unfinished;
    const delivery: SubagentDelivery = {
      open: () => checking,
      gap: text => body.unfinished!(text),
      take: () => asked < (body.continues ?? 0) && !body.signal.aborted && ++asked > 0,
      ask: gap => {
        debug.log('capsule.workspace', 'body-continued', { body: body.workdir.body!.id, turn: asked + 1, gap: gap.slice(0, 300) });
        return `The work is not delivered yet: ${gap}\nYour changes are still in ${body.cwd}. Finish what is missing, then end your turn. If you cannot finish it, end with one line: CHILD_HARNESS_END blocked <reason>.`;
      },
    };
    const optionsOf = (signal: AbortSignal) => isolationCatalog({ ...agentOptions({ ...body, signal }), cwd: body.cwd, delivery }, workspace, body.cwd);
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
      for (let gap = await body.unfinished?.(result.text) ?? null; gap && result.ok && registry.canResume(live()) && delivery.take(); gap = await delivery.gap(result.text))
        result = await ask(live(), delivery.ask(gap));
      const turns = 1 + asked;
      const task = registry.get(live());
      const end = childHarnessEndLine(result.text);
      const ok = result.ok && end?.state !== 'blocked' && task?.state === 'done' && !body.signal.aborted
        && !result.text.includes('[subagent incomplete');
      const incomplete = result.text.match(/\[subagent incomplete\s*·\s*reason:\s*([^\]\n·]+)/)?.[1]?.trim();
      const cause = body.signal.aborted ? 'fleet stopped it' : task?.error || (!result.ok ? result.text : '') || incomplete;
      const reason = ok ? 'subagent completed' : end?.state === 'blocked' ? `the body ended blocked: ${end.text}`
        : `subagent incomplete or aborted${cause ? `: ${cause}` : ''}`;
      return { state: ok ? 'done' : 'blocked', turns, sessionId: live(), ...(task?.answeredBy?.length ? { brains: task.answeredBy } : {}),
        reply: result.text, reason: redactSecretText(reason).replace(/\s+/g, ' ').trim().slice(0, 300) };
    } finally { checking = false; body.signal.removeEventListener('abort', abort); }
  };
  const capsule = hands ? hands(runBody, options.env) : createChildHarnessFleetDriver(host, { ...options, runBody });
  return {
    ...capsule, id: 'subagent',
    async spawn(input, driverPolicy, emit, fleetPolicy, onPid) {
      const params = input.params ?? {};
      let run = params.workdir as import('./workdir-contract.js').ElanWorkdirContract | undefined
        ?? resolveCurrentElanWorkdir({ run: randomUUID(), repo: typeof params.repo === 'string' ? params.repo : null });
      if (params.brainEnv && typeof params.brainEnv === 'object') { const env = { ...run.env }; rideBrain(env, params.brainEnv as Record<string, unknown>); run = { ...run, env }; }
      const read = isolation.read ?? isolationLedgerReader(run.stateRoot);
      let workspace = resolveCapsuleIsolation(isolationTags(params, read), read);
      const levels = ['L0', 'L1', 'L2a', 'L2b', 'L3'] as const;
      const floor = levels.find(l => l === params.isolationLevel);
      if (floor && levels.indexOf(floor) > levels.indexOf(workspace.level)) workspace = { ...workspace, level: floor };
      const row = { ...workspace, goal: input.goal ?? '', root: null as string | null };
      (isolation.record ?? (r => recordCapsuleWorkspace(run.stateRoot, r)))(row);
      emit({ kind: 'state', state: 'working', message: JSON.stringify({ kind: 'capsule-workspace', ...row }) });
      validateSubagentWorkspace(workspace, read);
      // L2b code needs git, tests and the pre-push type check on a checkout, so it keeps the worktree lifecycle below.
      if (workspace.level === 'L2a' && isolation.acquireSnapshot) {
        const repo = run.repo!; const baseSha = host.git(repo, ['rev-parse', run.base.sha ?? run.base.ref]).trim();
        const snapshot = await isolation.acquireSnapshot(repo, baseSha, run.stateRoot), id = randomUUID();
        const root = join(run.stateRoot, 'capsule-overlays', id), view = new CapsuleView(snapshot.root, join(root, 'upper'));
        mkdirSync(root, { recursive: true });
        const store = openWorkspaceStore(run.stateRoot);
        store.register(root, repo, 'capsule-ws', baseSha);
        const recordMount = (path?: string, active = true) => store.port.exclusive(() => {
          const row = store.port.rows().find(r => r.path === root)!;
          store.port.put({ ...row, lower: snapshot.root, upper: view.upper, salvageBeforeUnmount: true, mounts: path ? active ? [...new Set([...row.mounts, path])] : row.mounts.filter(m => m !== path) : row.mounts } as typeof row);
        });
        recordMount();
        const body = { goal: input.goal ?? '', workdir: elanWorkdirBody({ ...run, workspace }, id, { worktree: false }),
          cwd: snapshot.root, signal: new AbortController().signal, overlay: { view, recordMount } };
        const port = agentRegistrySubagentPort(registry, { ...agentOptions(body), cwd: body.cwd });
        let stopped = false;
        const driver = createSubagentFleetDriver({ ...port, abort(id) { stopped = true; return port.abort(id); }, spawn(args) {
          const task = port.spawn(args);
          return { ...task, done: task.done.then(async result => {
            result = { ...result, ok: result.ok && registry.get(task.id)?.state === 'done' && !result.text.includes('[subagent incomplete') };
            const commit = view.commit(repo, baseSha, body.goal);
            const refusal = securityResultRefusal(repo, baseSha, commit, { commitOnly: true });
            if (refusal) throw Error(`${refusal} (commit ${commit})`);
            const policy = options.shipToHqPolicy ?? loadShipToHqPolicy(join(policiesDir(), 'worker-fleet.yaml'));
            const end = { state: result.ok && !stopped ? 'done' as const : 'blocked' as const, turns: 1, sessionId: task.id, reply: result.text, reason: 'overlay handoff' };
            const shipped = shipLocal({ id, goalId: input.cellId ?? id, goal: body.goal, baseSha, commit, policy,
              end, git: args => host.git(repo, args) });
            if (!shipped.head) throw Error(shipped.line);
            let line = shipped.line;
            if (!stopped && !isShipMode(options.shipToHqPolicy === null ? null : policy, options.env ?? process.env)) {
              const salvagePolicy = options.salvagePushPolicy === undefined ? loadSalvagePushPolicy(join(policiesDir(), 'worker-fleet.yaml')) : options.salvagePushPolicy;
              if (!salvagePolicy || !host.openDraftPr) throw Error('Overlay draft handoff unavailable; local commit retained');
              const pushed = salvagePush({ id, goal: body.goal, baseSha, commit, end, policy: salvagePolicy,
                ops: { git: args => host.git(repo, args), openDraftPr: pr => host.openDraftPr!(repo, pr) } });
              if (!pushed.prUrl) throw Error(pushed.line); line = pushed.line;
            }
            store.port.exclusive(() => {
              const row = store.port.rows().find(r => r.path === root)!;
              store.port.put({ ...row, head: commit } as typeof row);
              for (const mount of row.mounts) store.port.unmount(mount);
              store.port.put({ ...row, head: commit, mounts: [], state: 'harvested', ownerAlive: false, pid: undefined } as typeof row);
            });
            await snapshot.release();
            return { ok: result.ok, text: `${result.text}\n${line}` };
          }).finally(() => { store.close(); /* On failure, keep the snapshot lease and upper for GC salvage. */ }) };
        } });
        const spawned = await driver.spawn(input, driverPolicy, emit, fleetPolicy, onPid);
        light.set(spawned.ref, driver); return spawned;
      }
      if (workspace.level === 'L2a' || workspace.level === 'L2b') {
        const policy = fleetPolicy?.drivers['child-harness'];
        if (!policy) throw new Error('Subagent capsules require the shared child-harness lifecycle policy');
        return capsule.spawn({ ...input, params: { ...params, workdir: { ...run, workspace } } }, policy, emit, fleetPolicy, onPid);
      }
      const snapshot = workspace.level === 'L1' ? await (isolation.acquireSnapshot?.(run.repo!, run.base.sha ?? run.base.ref, run.stateRoot)
        ?? Promise.reject(new Error(JSON.stringify({ code: 'snapshot-port-unavailable', ...workspace })))) : null;
      let released = false;
      const release = async () => { if (!released) { released = true; await snapshot?.release(); } };
      try {
        const body = { goal: input.goal ?? '', workdir: elanWorkdirBody({ ...run, workspace }, randomUUID(), { worktree: false }),
          cwd: snapshot?.root ?? '', signal: new AbortController().signal };
        const verdict = validateElanWorkdirContract(body.workdir, { scope: 'mission', policy: loadElanWorkdirPolicy() });
        if (!verdict.ok) throw new Error(JSON.stringify(verdict));
        const base = isolationCatalog({ ...agentOptions(body), cwd: body.cwd || undefined }, workspace, body.cwd);
        const port = agentRegistrySubagentPort(registry, base);
        const driver = createSubagentFleetDriver({ ...port, spawn(args) {
          const task = port.spawn(args);
          return { ...task, done: task.done.finally(release) };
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
  return createSubagentCapsuleFleetDriver(registry, await liveCapsuleAgentOptions(), realChildHarnessHost, env ? { env } : {}, { acquireSnapshot: (repo, base, state) => acquireLiveSnapshot(repo, base, 'fleet-subagent', state) }, hands);
}

/** What a live subagent body is given: the CLI's tools for its folder, and the brain its goal asked for. */
export async function liveCapsuleAgentOptions(): Promise<CapsuleAgentOptions> {
  const { buildCliAgentTools } = await import('../cli/agent-cli.js');
  const { reloadUserConfig } = await import('../user-config.js');
  const cfg = reloadUserConfig();
  return body => {
    const built = body.workdir.workspace?.level.startsWith('L2') ? buildCliAgentTools(cfg, undefined, body.cwd, undefined, body.overlay)
      : { specs: [], dispatch: async () => ({ code: 'workspace-tool-refused' }) };
    const { model, provider } = askedBrain(body.workdir.env);
    return {
      ...(provider ? { provider } : {}),
      // Without this the model family's chat budget applies (20 rounds for GLM), which ends a code cell while it still reads.
      maxTurns: loadWorkerCapabilityPolicy().subagent.defaultMaxTurns,
      definition: { name: 'fleet-subagent', ...(model ? { model } : {}), tools: built.specs.map(t => t.name),
        systemPrompt: `Complete the assigned capsule goal in ${body.cwd}. Write deliverable artifacts to ${body.workdir.body!.artifactsDir}. The fleet owns salvage and handoff.` },
      tools: built.specs, dispatchTool: (name, args) => built.dispatch(name, args, { signal: body.signal }),
    };
  };
}
