import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml, parseAllDocuments } from 'yaml';
import { effectiveInstanceRoot } from '../instance/resolve.js';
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

function graphYamlFiles(directory: string): string[] {
  const entries = readdirSync(directory, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return graphYamlFiles(path);
    return entry.isFile() && /\.ya?ml$/i.test(entry.name) ? [path] : [];
  });
}

function declaredEventTargets(root: string): DeclaredEventTarget[] {
  const targets: DeclaredEventTarget[] = [];
  const graphIds = new Map<string, string>();
  for (const graphPath of graphYamlFiles(join(root, 'graphs'))) {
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
      if (!trigger || typeof trigger !== 'object' || Array.isArray(trigger))
        throw new Error(`invalid graph event trigger declaration: ${graphPath}`);
      const declaration = trigger as Record<string, unknown>;
      if (typeof graph.graph_id !== 'string' || !graph.graph_id.trim() ||
          typeof declaration.from !== 'string' || !declaration.from.trim() ||
          typeof declaration.on !== 'string' || !declaration.on.trim())
        throw new Error(`invalid graph event trigger declaration: ${graphPath}`);
      const previousPath = graphIds.get(graph.graph_id);
      if (previousPath) throw new Error(`duplicate graph event target id: ${graph.graph_id} (${previousPath}, ${graphPath})`);
      graphIds.set(graph.graph_id, graphPath);
      targets.push({ graphId: graph.graph_id, graphPath, from: declaration.from, on: declaration.on });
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

async function dispatchToDeclaredTargets(source: { from: string; on: string; dedupeKey: string; payload: unknown },
  options: DeclaredEventRoutingOptions): Promise<DispatchedGraphTriggerRun[]> {
  const results: DispatchedGraphTriggerRun[] = [];
  for (const target of declaredEventTargets(resolve(options.graphRoot))) {
    if (target.from !== source.from || target.on !== source.on) continue;
    results.push(await dispatchGraphTriggerRun({
      graphId: target.graphId, graphPath: target.graphPath,
      triggerId: `event:${target.from}:${target.on}:${target.graphId}`, dedupeKey: source.dedupeKey,
      payload: source.payload,
    }, { registryRoot: options.registryRoot, stateRoot: options.stateRoot, runRoot: options.stateRoot,
      ...(options.now ? { now: options.now } : {}), ...(options.eventNow ? { eventNow: options.eventNow } : {}),
      graphRunOptions: { quiet: true, routeGraphEvents: false },
    }));
  }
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
      if (saved.status !== 'running') return { registration, claimed: true, state: saved };
    }
    const mode = saved ? 'resume' : 'start';
    const state = await runGraph(input.graphPath, {
      ...options.graphRunOptions,
      ...(mode === 'resume' ? { resumeRunId: registration.runId } : { runId: registration.runId, input: input.payload }),
      signal: controller.signal, ...(options.eventNow ? { eventNow: options.eventNow } : {}),
      deps: { ...options.graphRunOptions?.deps, root: stateRoot,
        withPersistFence: (_state, persist) => withGraphTriggerDispatchLeaseFence(lease.lease, persist,
          options.now ? { now: options.now } : {}) },
    });
    if (leaseLost) throw new Error(`graph trigger dispatch lease lost: ${input.triggerId}/${input.dedupeKey}`);
    return { registration, claimed: true, mode, state };
  } finally {
    clearInterval(heartbeat);
    releaseGraphTriggerDispatchLease(lease.lease);
  }
}
