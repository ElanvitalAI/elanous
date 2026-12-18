import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { openMsgStore, type MsgStore } from '../msg/msg-store.js';
import type { GraphEvent, GraphEventBus } from './graph-events.js';
import { graphRunEventLedgerPath } from './graph-run-event-ledger.js';
import { matchesGraphSubscriptionEvent } from './graph-subscriptions.js';

export type GraphExternalSubscriptionChannel = 'msg' | 'webhook' | 'sse';

export interface GraphExternalSubscribePolicy {
  readonly version: number;
  readonly allowedChannels: readonly GraphExternalSubscriptionChannel[];
  readonly allowedWebhookProtocols: readonly string[];
  readonly allowedEventTypes: readonly string[];
  readonly defaultEventType: string;
  readonly maxSubscriptionsPerGraph: number;
  readonly webhookTimeoutMs: number;
}

export interface GraphExternalSubscription {
  readonly id: string;
  readonly graphId: string;
  readonly runId?: string;
  readonly channel: GraphExternalSubscriptionChannel;
  readonly target: string;
  readonly type: string;
  readonly match?: Readonly<Record<string, string>>;
  readonly createdAt: string;
}

export interface SaveGraphExternalSubscriptionInput {
  readonly id?: string;
  readonly graphId: string;
  readonly runId?: string;
  readonly channel: GraphExternalSubscriptionChannel;
  readonly target: string;
  readonly type?: string;
  readonly match?: Readonly<Record<string, string>>;
  readonly now?: Date;
}

export interface ExternalDispatchRecord {
  readonly subscriptionId: string;
  readonly channel: GraphExternalSubscriptionChannel;
  readonly target: string;
  readonly ok: boolean;
  readonly error?: string;
}

export type GraphSseEventListener = (event: GraphEvent, subscription: GraphExternalSubscription) => void;

const DEFAULT_EXT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-node-subscribe-external.yaml',
);

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNonEmptyStrings(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error(`graph-node-subscribe-external policy invalid ${field}`);
  }
  return Object.freeze(value.map((v) => v.trim()));
}

export function parseGraphExternalSubscribePolicy(raw: unknown): GraphExternalSubscribePolicy {
  const doc = asRecord(raw);
  if (
    !doc
    || typeof doc.version !== 'number' || !Number.isInteger(doc.version) || doc.version <= 0
    || typeof doc.default_event_type !== 'string' || !doc.default_event_type.trim()
    || typeof doc.max_subscriptions_per_graph !== 'number' || !Number.isInteger(doc.max_subscriptions_per_graph) || doc.max_subscriptions_per_graph <= 0
    || typeof doc.webhook_timeout_ms !== 'number' || !Number.isInteger(doc.webhook_timeout_ms) || doc.webhook_timeout_ms <= 0
  ) {
    throw new Error('graph-node-subscribe-external policy invalid');
  }
  const channels = asNonEmptyStrings(doc.allowed_channels, 'allowed_channels');
  for (const ch of channels) {
    if (ch !== 'msg' && ch !== 'webhook' && ch !== 'sse') {
      throw new Error(`graph-node-subscribe-external unsupported channel: ${ch}`);
    }
  }
  const allowedEventTypes = asNonEmptyStrings(doc.allowed_event_types, 'allowed_event_types');
  if (!allowedEventTypes.includes(doc.default_event_type.trim())) {
    throw new Error('graph-node-subscribe-external default_event_type not in allowed_event_types');
  }
  return Object.freeze({
    version: doc.version,
    allowedChannels: Object.freeze(channels as readonly GraphExternalSubscriptionChannel[]),
    allowedWebhookProtocols: asNonEmptyStrings(doc.allowed_webhook_protocols, 'allowed_webhook_protocols'),
    allowedEventTypes,
    defaultEventType: doc.default_event_type.trim(),
    maxSubscriptionsPerGraph: doc.max_subscriptions_per_graph,
    webhookTimeoutMs: doc.webhook_timeout_ms,
  });
}

let cachedExtPolicy: GraphExternalSubscribePolicy | undefined;

export function loadGraphExternalSubscribePolicy(
  policyPath: string = DEFAULT_EXT_POLICY_PATH,
): GraphExternalSubscribePolicy {
  if (policyPath === DEFAULT_EXT_POLICY_PATH && cachedExtPolicy) return cachedExtPolicy;
  const parsed = parseGraphExternalSubscribePolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_EXT_POLICY_PATH) cachedExtPolicy = parsed;
  return parsed;
}

function externalSubscriptionsDir(root: string, graphId: string): string {
  if (!SAFE_SEGMENT.test(graphId)) throw new Error(`invalid graphId: ${graphId}`);
  return join(root, 'graph-runs', graphId, '_external-subscriptions');
}

function validateExternalTarget(
  channel: GraphExternalSubscriptionChannel,
  target: string,
  policy: GraphExternalSubscribePolicy,
): string {
  const trimmed = target.trim();
  if (!trimmed) throw new Error('subscription target is required');
  if (channel === 'webhook') {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`invalid webhook URL: ${trimmed}`);
    }
    if (!policy.allowedWebhookProtocols.includes(parsed.protocol)) {
      throw new Error(`disallowed webhook protocol: ${parsed.protocol}`);
    }
    return parsed.toString();
  }
  if (!SAFE_SEGMENT.test(trimmed)) {
    throw new Error(`invalid ${channel} target: ${trimmed}`);
  }
  return trimmed;
}

export function listGraphExternalSubscriptions(
  root: string,
  graphId: string,
  runId?: string,
): GraphExternalSubscription[] {
  const dir = externalSubscriptionsDir(root, graphId);
  if (!existsSync(dir)) return [];
  const found: GraphExternalSubscription[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const rec = asRecord(raw);
      if (
        !rec
        || typeof rec.id !== 'string'
        || typeof rec.graphId !== 'string'
        || typeof rec.channel !== 'string'
        || typeof rec.target !== 'string'
        || typeof rec.type !== 'string'
        || name !== `${rec.id}.json`
      ) {
        continue;
      }
      const sub = rec as unknown as GraphExternalSubscription;
      if (runId !== undefined && sub.runId !== undefined && sub.runId !== runId) continue;
      found.push(sub);
    } catch {
      // Ignore unreadable files; fail-soft on listing while individual writes are atomic.
    }
  }
  return found;
}

/** Persist an external node-change subscription (graph-wide or run-scoped) across msg/webhook/sse channels. */
export function saveGraphExternalSubscription(
  root: string,
  input: SaveGraphExternalSubscriptionInput,
  policy: GraphExternalSubscribePolicy = loadGraphExternalSubscribePolicy(),
): GraphExternalSubscription {
  if (!SAFE_SEGMENT.test(input.graphId)) {
    throw new Error(`invalid graphId: ${input.graphId}`);
  }
  if (input.runId !== undefined && !SAFE_SEGMENT.test(input.runId)) {
    throw new Error(`invalid runId: ${input.runId}`);
  }
  if (!policy.allowedChannels.includes(input.channel)) {
    throw new Error(`unsupported subscription channel: ${String(input.channel)}`);
  }
  const eventType = (input.type ?? policy.defaultEventType).trim();
  if (!policy.allowedEventTypes.includes(eventType)) {
    throw new Error(`unsupported subscription event type: ${eventType}`);
  }
  const target = validateExternalTarget(input.channel, input.target, policy);
  const id = (input.id ?? `sub-${randomUUID().slice(0, 12)}`).trim();
  if (!SAFE_SEGMENT.test(id)) throw new Error(`invalid subscription id: ${id}`);

  const dir = externalSubscriptionsDir(root, input.graphId);
  const existing = listGraphExternalSubscriptions(root, input.graphId);
  if (!existing.some((item) => item.id === id) && existing.length >= policy.maxSubscriptionsPerGraph) {
    throw new Error(`subscription cap exceeded for graph ${input.graphId}`);
  }

  const record: GraphExternalSubscription = {
    id,
    graphId: input.graphId,
    ...(input.runId ? { runId: input.runId } : {}),
    channel: input.channel,
    target,
    type: eventType,
    ...(input.match && Object.keys(input.match).length ? { match: { ...input.match } } : {}),
    createdAt: (input.now ?? new Date()).toISOString(),
  };

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${id}.json`);
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
  return record;
}

export function removeGraphExternalSubscription(root: string, graphId: string, id: string): boolean {
  if (!SAFE_SEGMENT.test(id)) return false;
  const file = join(externalSubscriptionsDir(root, graphId), `${id}.json`);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}

const sseListeners = new Map<string, Set<GraphSseEventListener>>();

/** Register an in-process SSE listener for live external node-change events. */
export function registerGraphSseListener(target: string, listener: GraphSseEventListener): () => void {
  const bucket = sseListeners.get(target) ?? new Set<GraphSseEventListener>();
  bucket.add(listener);
  sseListeners.set(target, bucket);
  return () => {
    bucket.delete(listener);
    if (bucket.size === 0) sseListeners.delete(target);
  };
}

// Resolve at delivery so existing subscriptions also respect the landing supervisor.
function graphMailRecipient(graphId: string, target: string): string {
  return graphId.toLowerCase() === 'land-graph' && target.toUpperCase() === 'OP' ? 'TRAIN-MANAGER' : target;
}

/** Dispatch one graph event to all matching graph-wide and run-scoped external subscriptions. */
export async function dispatchGraphExternalSubscriptions(
  root: string,
  event: GraphEvent,
  deps: {
    readonly openStore?: () => MsgStore;
    readonly fetchFn?: typeof fetch;
    readonly policy?: GraphExternalSubscribePolicy;
  } = {},
): Promise<readonly ExternalDispatchRecord[]> {
  const policy = deps.policy ?? loadGraphExternalSubscribePolicy();
  const subs = listGraphExternalSubscriptions(root, event.graphId, event.runId);
  const results: ExternalDispatchRecord[] = [];
  let store: MsgStore | undefined;

  try {
    for (const sub of subs) {
      if (sub.type !== event.type || !matchesGraphSubscriptionEvent(event, sub.match)) continue;
      if (sub.channel === 'msg') {
        const target = graphMailRecipient(event.graphId, sub.target);
        try {
          const digest = createHash('sha256').update(`${event.eventId}\0${sub.id}\0${target}`).digest('hex');
          const outcome = typeof event.data?.outcome === 'string' ? event.data.outcome : '-';
          (store ??= (deps.openStore ?? (() => openMsgStore(join(root, 'msg', 'messages.db'))))()).appendWithProvenance(
            {
              from: 'GRAPH',
              to: target,
              kind: 'progress',
              body: `Graph ${event.graphId} / run ${event.runId} · ${event.type} · node=${event.source.nodeId ?? '-'} · outcome=${outcome} · sequence=${event.sequence} · event=${event.eventId}`,
            },
            `coord:${digest}:${target}`,
          );
          results.push({ subscriptionId: sub.id, channel: sub.channel, target, ok: true });
        } catch (error) {
          results.push({
            subscriptionId: sub.id,
            channel: sub.channel,
            target,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      } else if (sub.channel === 'webhook') {
        const fetchImpl = deps.fetchFn ?? fetch;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), policy.webhookTimeoutMs);
        try {
          const res = await fetchImpl(sub.target, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-elanous-event-id': event.eventId,
              'x-elanous-subscription-id': sub.id,
            },
            body: JSON.stringify({
              subscriptionId: sub.id,
              graphId: event.graphId,
              runId: event.runId,
              sequence: event.sequence,
              type: event.type,
              nodeId: event.source.nodeId ?? null,
              emittedAt: event.emittedAt,
              data: event.data ?? {},
            }),
            signal: controller.signal,
          });
          results.push({
            subscriptionId: sub.id,
            channel: sub.channel,
            target: sub.target,
            ok: res.ok,
            ...(res.ok ? {} : { error: `http-${res.status}` }),
          });
        } catch (error) {
          results.push({
            subscriptionId: sub.id,
            channel: sub.channel,
            target: sub.target,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          clearTimeout(timer);
        }
      } else if (sub.channel === 'sse') {
        const listeners = sseListeners.get(sub.target);
        if (listeners) {
          for (const listener of listeners) {
            try {
              listener(event, sub);
            } catch {
              // Listener failures stay isolated.
            }
          }
        }
        results.push({ subscriptionId: sub.id, channel: sub.channel, target: sub.target, ok: true });
      }
    }
  } finally {
    store?.close();
  }

  return results;
}

export interface GraphRunMsgSubscriber {
  readonly to: string;
  readonly type: string;
  readonly match?: Readonly<Record<string, string>>;
}

function directory(root: string, graphId: string, runId: string): string {
  return join(dirname(graphRunEventLedgerPath(root, graphId, runId)), `${runId}.subscribers`);
}

function recipientFile(root: string, graphId: string, runId: string, to: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(to)) throw new Error('subscriber must be a seat address');
  return join(directory(root, graphId, runId), `${to}.json`);
}

/** A subscriber can change its filter while the runner is active; each event reads the latest declaration. */
export function saveGraphRunMsgSubscriber(root: string, graphId: string, runId: string, subscriber: GraphRunMsgSubscriber): void {
  if (!subscriber.type.trim()) throw new Error('subscriber event type is required');
  const file = recipientFile(root, graphId, runId, subscriber.to);
  if (!existsSync(join(dirname(dirname(file)), `${runId}.json`)))
    throw new Error(`no run: ${graphId}/${runId}`);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(subscriber)}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(temporary, file);
}

function subscribers(root: string, graphId: string, runId: string): GraphRunMsgSubscriber[] {
  const dir = directory(root, graphId, runId);
  if (!existsSync(dir)) return [];
  const found: GraphRunMsgSubscriber[] = [];
  for (const name of readdirSync(dir).filter(name => name.endsWith('.json')).sort()) {
    try {
      const subscriber: unknown = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (!subscriber || typeof subscriber !== 'object' || Array.isArray(subscriber) ||
          typeof (subscriber as GraphRunMsgSubscriber).to !== 'string' ||
          typeof (subscriber as GraphRunMsgSubscriber).type !== 'string' ||
          name !== `${(subscriber as GraphRunMsgSubscriber).to}.json`)
        throw new Error('invalid subscriber declaration');
      found.push(subscriber as GraphRunMsgSubscriber);
    } catch (error) {
      debug.log('graph.run-msg', 'subscriber-unreadable', { graphId, runId, file: name,
        reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    }
  }
  return found;
}

/** Reuses the graph bus and graph-subscriptions matcher; idempotent msg provenance is per recipient and event. */
export function registerGraphRunMsgSubscribers(bus: GraphEventBus, scope: { graphId: string; runId: string; dryRun?: boolean },
  root: string, openStore: () => MsgStore = () => openMsgStore(join(root, 'msg', 'messages.db'))): () => void {
  let store: MsgStore | undefined;
  const unsubscribe = bus.subscribe(event => {
    if (scope.dryRun || event.graphId !== scope.graphId || event.runId !== scope.runId) return;
    try {
      for (const subscriber of subscribers(root, scope.graphId, scope.runId)) {
        if (subscriber.type !== event.type || !matchesGraphSubscriptionEvent(event, subscriber.match)) continue;
        try {
          const to = graphMailRecipient(event.graphId, subscriber.to);
          const digest = createHash('sha256').update(`${event.eventId}\0${to}`).digest('hex');
          const outcome = typeof event.data?.outcome === 'string' ? event.data.outcome : '-';
          (store ??= openStore()).appendWithProvenance({ from: 'GRAPH', to, kind: 'progress',
            body: `Graph ${event.graphId} / run ${event.runId} · ${event.type} · node=${event.source.nodeId ?? '-'} · outcome=${outcome} · sequence=${event.sequence} · event=${event.eventId}` },
          `coord:${digest}:${to}`);
        } catch (error) {
          debug.log('graph.run-msg', 'delivery-failed', { graphId: scope.graphId, runId: scope.runId,
            eventId: event.eventId, subscriber: subscriber.to, reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
        }
      }
      void dispatchGraphExternalSubscriptions(root, event, { openStore }).catch((error: unknown) => {
        debug.log('graph.run-msg', 'external-delivery-failed', { graphId: scope.graphId, runId: scope.runId,
          eventId: event.eventId, reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
      });
    } catch (error) {
      debug.log('graph.run-msg', 'delivery-failed', { graphId: scope.graphId, runId: scope.runId,
        eventId: event.eventId, reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    }
  });
  return () => { unsubscribe(); store?.close(); };
}
