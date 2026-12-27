import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parse as parseYaml, parseAllDocuments } from 'yaml';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { debug } from '../debug/log.js';
import { runGraph, type GraphRunOptions, type GraphRunState } from '../graph-runner/runner.js';
import { registerGraphTriggerRun, type GraphTriggerRunRegistration, type RegisteredGraphTriggerRun } from './registry.js';
import { claimGraphTriggerDispatchLease, GRAPH_TRIGGER_DISPATCH_LEASE_MS, GRAPH_TRIGGER_DISPATCH_RENEWAL_DIVISOR,
  releaseGraphTriggerDispatchLease, renewGraphTriggerDispatchLease, withGraphTriggerDispatchLeaseFence } from './graph-trigger-dispatch-lease.js';

export interface DispatchGraphTriggerRunInput extends GraphTriggerRunRegistration {
  graphPath: string;
  payload?: unknown;
}

export interface DispatchedGraphTriggerRun {
  registration: RegisteredGraphTriggerRun;
  claimed: boolean;
  mode?: 'start' | 'resume';
  state?: GraphRunState;
}

export interface GraphTriggerEvent {
  readonly graphId: string;
  readonly runId: string;
  readonly eventId: string;
  readonly sequence: number;
  readonly type: string;
  readonly emittedAt: string;
  readonly source: { readonly kind: 'runner' | 'node'; readonly nodeId?: string };
  readonly data?: Readonly<Record<string, unknown>>;
}

interface DeclaredEventTarget { graphId: string; graphPath: string; from: string; on: string }

function graphYamlFiles(directory: string, watchDirectory: string): string[] {
  const entries = readdirSync(directory, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return path === watchDirectory ? [] : graphYamlFiles(path, watchDirectory);
    return entry.isFile() && /\.ya?ml$/i.test(entry.name) ? [path] : [];
  });
}

// Every routed graph event resolves declared targets. Re-parsing the whole graphs/ tree per event
// (1000+ YAML files) pinned the CPU for tens of seconds on one release run (SIM-CLI-INTRODUCED-THREE-HANG).
// Parse once per root and reuse while every file's path and content is unchanged, so an added, edited,
// or removed graph is still observed on the very next event. Invalid declarations are never cached.
const declaredEventTargetCache = new Map<string, { fingerprint: string; targets: readonly DeclaredEventTarget[] }>();

function declaredEventTargets(root: string): DeclaredEventTarget[] {
  const graphPaths = graphYamlFiles(join(root, 'graphs'), join(root, 'graphs', 'feed-watches'));
  const fingerprint = graphPaths.map((graphPath) => {
    const digest = createHash('sha256').update(readFileSync(graphPath)).digest('hex');
    return `${graphPath}\0${digest}`;
  }).join('\n');
  const cached = declaredEventTargetCache.get(root);
  if (cached?.fingerprint === fingerprint) return cached.targets.map((target) => ({ ...target }));
  const targets = parseDeclaredEventTargets(graphPaths);
  declaredEventTargetCache.set(root, { fingerprint, targets: targets.map((target) => ({ ...target })) });
  return targets;
}

function parseDeclaredEventTargets(graphPaths: readonly string[]): DeclaredEventTarget[] {
  const targets: DeclaredEventTarget[] = [];
  const graphIds = new Map<string, string>();
  for (const graphPath of graphPaths) {
    const documents = parseAllDocuments(readFileSync(graphPath, 'utf8'));
    for (const document of documents) {
      if (document.errors.length > 0) throw document.errors[0];
      const value: unknown = document.toJS();
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const graph = value as Record<string, unknown>;
      const triggers = graph.triggers;
      if (!triggers || typeof triggers !== 'object' || Array.isArray(triggers)) continue;
      const trigger = (triggers as Record<string, unknown>).event;
      if (trigger === undefined) continue;
      const declarations = Array.isArray(trigger) ? trigger : [trigger];
      const head = graph.apiVersion === 'elanous.dev/graph/v2' && graph.graph && typeof graph.graph === 'object' && !Array.isArray(graph.graph)
        ? graph.graph as Record<string, unknown> : undefined;
      const graphId = head ? head.id : graph.graph_id;
      if (declarations.length === 0 || typeof graphId !== 'string' || !graphId.trim())
        throw new Error(`invalid graph event trigger declaration: ${graphPath}`);
      const previousPath = graphIds.get(graphId);
      if (previousPath) throw new Error(`duplicate graph event target id: ${graphId} (${previousPath}, ${graphPath})`);
      graphIds.set(graphId, graphPath);
      const seen = new Set<string>();
      for (const declaration of declarations) {
        if (!declaration || typeof declaration !== 'object' || Array.isArray(declaration) ||
            typeof declaration.from !== 'string' || !declaration.from.trim() ||
            typeof declaration.on !== 'string' || !declaration.on.trim())
          throw new Error(`invalid graph event trigger declaration: ${graphPath}`);
        const key = JSON.stringify([declaration.from, declaration.on]);
        if (seen.has(key)) throw new Error(`duplicate graph event trigger declaration: ${graphPath}`);
        seen.add(key);
        targets.push({ graphId, graphPath, from: declaration.from, on: declaration.on });
      }
    }
  }
  return targets;
}

/** A supervisor decision announced to graphs that declare `triggers.event: { from: <supervisorId>, on: <type> }`. */
export interface SupervisorTriggerEvent {
  readonly supervisorId: string;
  readonly targetGraphId: string;
  readonly targetRunId: string;
  readonly eventId: string;
  readonly type: string;
  readonly emittedAt: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface DeclaredEventRoutingOptions {
  graphRoot: string;
  registryRoot: string;
  stateRoot: string;
  now?: () => number;
  eventNow?: () => Date;
}

async function dispatchToDeclaredTargets(source: { from: string; on: string; dedupeKey: string; payload: unknown; subscriptionId?: string },
  options: DeclaredEventRoutingOptions): Promise<DispatchedGraphTriggerRun[]> {
  const targets = declaredEventTargets(resolve(options.graphRoot))
    .filter((target) => target.from === source.from && target.on === source.on);
  const dispatch = (target: DeclaredEventTarget) => dispatchGraphTriggerRun({
      graphId: target.graphId, graphPath: target.graphPath,
      triggerId: source.subscriptionId === undefined ? `event:${target.from}:${target.on}:${target.graphId}`
        : `feed:${JSON.stringify([target.from, target.on, target.graphId, source.subscriptionId])}`,
      dedupeKey: source.dedupeKey,
      payload: source.payload,
    }, { registryRoot: options.registryRoot, stateRoot: options.stateRoot, runRoot: options.stateRoot,
      ...(options.now ? { now: options.now } : {}), ...(options.eventNow ? { eventNow: options.eventNow } : {}),
      graphRunOptions: { quiet: true, routeGraphEvents: false },
    });
  // A slow feed subscriber must not delay the other targets.
  if (source.subscriptionId !== undefined) {
    const settled = await Promise.allSettled(targets.map(dispatch));
    return settled.map((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
  }
  const results: DispatchedGraphTriggerRun[] = [];
  for (const target of targets) results.push(await dispatch(target));
  return results;
}

/** Route real graph events to declared target graphs; the durable trigger registry deduplicates redelivery. */
export async function dispatchGraphEventToDeclaredTargets(event: GraphTriggerEvent,
  options: DeclaredEventRoutingOptions): Promise<DispatchedGraphTriggerRun[]> {
  if (!event.eventId.trim() || !event.graphId.trim() || !event.type.trim())
    throw new Error('graph event routing requires graphId, type, and eventId');
  return dispatchToDeclaredTargets({ from: event.graphId, on: event.type,
    dedupeKey: `${event.graphId}:${event.runId}:${event.eventId}`, payload: { graphEvent: event } }, options);
}

/** Route a supervisor event through the same declared targets and trigger registry as graph events. */
export async function dispatchSupervisorEventToDeclaredTargets(event: SupervisorTriggerEvent,
  options: DeclaredEventRoutingOptions): Promise<DispatchedGraphTriggerRun[]> {
  if (!event.supervisorId.trim() || !event.type.trim() || !event.eventId.trim() ||
      !event.targetGraphId.trim() || !event.targetRunId.trim())
    throw new Error('supervisor event routing requires supervisorId, type, eventId, targetGraphId, and targetRunId');
  return dispatchToDeclaredTargets({ from: event.supervisorId, on: event.type,
    dedupeKey: `${event.supervisorId}:${event.targetGraphId}:${event.targetRunId}:${event.eventId}`,
    payload: { supervisorEvent: event } }, options);
}

/** Route a source event (e.g. a watch graph's feed.<source>.item) through the same declared targets and trigger registry. */
export async function dispatchSourceEventToDeclaredTargets(
  source: { from: string; on: string; dedupeKey: string; payload: unknown; subscriptionId?: string },
  options: DeclaredEventRoutingOptions): Promise<DispatchedGraphTriggerRun[]> {
  if (!source.from.trim() || !source.on.trim() || !source.dedupeKey.trim())
    throw new Error('source event routing requires from, on, and dedupeKey');
  return dispatchToDeclaredTargets(source, options);
}

/** Shared trigger ingress: bind identity, claim its lease, and start or resume the corresponding graph run. */
export async function dispatchGraphTriggerRun(input: DispatchGraphTriggerRunInput, options: {
  registryRoot?: string;
  stateRoot?: string;
  runRoot?: string;
  now?: () => number;
  leaseMs?: number;
  createRunId?: () => string;
  eventNow?: () => Date;
  graphRunOptions?: Pick<GraphRunOptions, 'eventBus' | 'quiet' | 'deps' | 'routeGraphEvents'>;
  /** WEAVE-ORGAN-SIGNAL-TRIGGER: where weaves declaring `weave:<id>.done` live (default = loop root graphs/ ⊕ state graphs/) · false = no announce. */
  weaveSignalDirs?: readonly string[] | false;
} = {}): Promise<DispatchedGraphTriggerRun> {
  const graphDoc = parseYaml(readFileSync(input.graphPath, 'utf8')) as unknown;
  const graphRoot = graphDoc && typeof graphDoc === 'object' && !Array.isArray(graphDoc)
    ? graphDoc as Record<string, unknown> : undefined;
  const v2Head = graphRoot?.apiVersion === 'elanous.dev/graph/v2'
    && graphRoot.graph && typeof graphRoot.graph === 'object' && !Array.isArray(graphRoot.graph)
    ? graphRoot.graph as Record<string, unknown> : undefined;
  const actualGraphId = typeof graphRoot?.graph_id === 'string' && graphRoot.graph_id.trim()
    ? graphRoot.graph_id
    : typeof v2Head?.id === 'string' && v2Head.id.trim()
      ? v2Head.id
      : undefined;
  if (actualGraphId !== input.graphId)
    throw new Error(`graph trigger graph identity mismatch: ${input.graphId} != ${String(actualGraphId)}`);

  const defaultRoot = effectiveInstanceRoot();
  const registryRoot = resolve(options.registryRoot ?? defaultRoot);
  const stateRoot = resolve(options.stateRoot ?? registryRoot);
  const runRoot = resolve(options.runRoot ?? stateRoot);
  if (runRoot !== stateRoot) throw new Error('graph trigger runRoot must match its registered stateRoot');

  const registration = registerGraphTriggerRun({ triggerId: input.triggerId, dedupeKey: input.dedupeKey, graphId: input.graphId }, {
    registryRoot, stateRoot, ...(options.createRunId ? { createRunId: options.createRunId } : {}),
  });
  const leaseMs = options.leaseMs ?? GRAPH_TRIGGER_DISPATCH_LEASE_MS;
  const lease = claimGraphTriggerDispatchLease({
    triggerId: registration.triggerId, dedupeKey: registration.dedupeKey,
    graphId: registration.graphId, runId: registration.runId,
  }, {
    registryRoot, stateRoot, ...(options.now ? { now: options.now } : {}), leaseMs,
  });
  if (!lease.claimed) return { registration, claimed: false };

  const statePath = join(stateRoot, 'graph-runs', input.graphId, `${registration.runId}.json`);
  // WEAVE-ORGAN-SIGNAL-TRIGGER: a weave (graph v2) that ended done announces `weave:<id>.done` to the weaves that declared it
  // (W11 → W24 · a weave that forms an organ). The registry dedupes redelivery; a target that failed to start last time is logged per target and
  // retried by the next delivery of this run's start (the early return above re-announces) — this run is never failed by it.
  const announceDone = async (done: GraphRunState): Promise<void> => {
    if (done.status !== 'done' || graphRoot?.apiVersion !== 'elanous.dev/graph/v2' || options.weaveSignalDirs === false) return;
    try {
      const { announceWeaveDone, defaultWeaveSignalDirs } = await import('./weave-organ-trigger.js');
      const routed = await announceWeaveDone(done, { targetDirs: options.weaveSignalDirs ?? defaultWeaveSignalDirs(stateRoot), registryRoot, stateRoot,
        ...(options.graphRunOptions ? { graphRunOptions: { quiet: options.graphRunOptions.quiet, deps: options.graphRunOptions.deps } } : {}) });
      for (const r of routed) if (r.error) debug.log('graph.trigger-router', 'weave-done-target-failed', { graphId: input.graphId, runId: registration.runId,
        target: r.target, error: r.error.slice(0, 300) }, { level: 'warn' });
    } catch (error) {
      debug.log('graph.trigger-router', 'weave-done-announce-failed', { graphId: input.graphId, runId: registration.runId,
        error: String(error).slice(0, 300) }, { level: 'warn' });
    }
  };
  const controller = new AbortController();
  let leaseLost = false;
  // Source: keep renewal timers positive even when a test injects a very short lease window.
  const renewalMs = Math.max(1, Math.floor(leaseMs / GRAPH_TRIGGER_DISPATCH_RENEWAL_DIVISOR));
  const heartbeat = setInterval(() => {
    try {
      if (renewGraphTriggerDispatchLease(lease.lease, { ...(options.now ? { now: options.now } : {}), leaseMs })) return;
      leaseLost = true;
      controller.abort(new Error(`graph trigger dispatch lease lost: ${input.triggerId}/${input.dedupeKey}`));
    } catch (error) {
      leaseLost = true;
      controller.abort(error);
    }
  }, renewalMs);
  try {
    let saved: GraphRunState | undefined;
    if (existsSync(statePath)) {
      saved = JSON.parse(readFileSync(statePath, 'utf8')) as GraphRunState;
      if (saved.graphId !== input.graphId || saved.runId !== registration.runId)
        throw new Error(`graph trigger run identity mismatch: ${input.graphId}/${registration.runId}`);
      if (saved.status !== 'running') {
        // WEAVE-ORGAN-SIGNAL-TRIGGER: a redelivered start of a weave that already ended done re-announces its end — a chain whose
        // target failed to start last time is recovered (targets that did start answer `duplicate` from the registry)
        await announceDone(saved);
        return { registration, claimed: true, state: saved };
      }
    }
    const mode = saved ? 'resume' : 'start';
    const state = await runGraph(input.graphPath, {
      ...options.graphRunOptions,
      ...(mode === 'resume' ? { resumeRunId: registration.runId } : { runId: registration.runId, input: input.payload }),
      signal: controller.signal, ...(options.eventNow ? { eventNow: options.eventNow } : {}),
      deps: { startedBy: 'trigger', ...options.graphRunOptions?.deps, root: stateRoot,
        withPersistFence: (_state, persist) => withGraphTriggerDispatchLeaseFence(lease.lease, persist,
          options.now ? { now: options.now } : {}) },
    });
    if (leaseLost) throw new Error(`graph trigger dispatch lease lost: ${input.triggerId}/${input.dedupeKey}`);
    await announceDone(state);
    return { registration, claimed: true, mode, state };
  } finally {
    clearInterval(heartbeat);
    releaseGraphTriggerDispatchLease(lease.lease);
  }
}
