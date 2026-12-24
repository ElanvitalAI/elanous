// FEED-WATCH-GRAPH — the watch graph: poll every subscribed source through its provider plugin,
// dedupe on the item id, and emit feed.<source>.item events (dedupeKey = item id) to the user
// graphs that declared `triggers.event: { from: <watch id>, on: feed.<source>.item }`.
//
// YAML is canon: a watch graph is a graph yaml (`graph_id` + `feed.subscriptions`) parsed by
// parseFeedWatchGraph; user graphs stay plain graph yamls. The only execution path is the shared
// trigger ingress (dispatchSourceEventToDeclaredTargets → dispatchGraphTriggerRun → runGraph).
//
// 세 얼굴: 관측 = this poll's emitted events ⊕ the persisted seen set / 판단 근거 = the item id
//          the provider parsed / 수복과 인계 = a seen key is written right after its dispatch
//          returned, so a crashed tick re-emits the item on the next poll instead of losing it.

import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  dispatchSourceEventToDeclaredTargets,
  type DispatchedGraphTriggerRun,
} from './graph-trigger-dispatch.js';
import {
  FEED_SOURCES,
  feedItemEventType,
  getFeedProvider,
  httpFeedTransport,
  type FeedItem,
  type FeedProviderPlugin,
  type FeedSource,
  type FeedSubscription,
  type FeedSubscriptionMode,
  type FeedTransport,
} from './feed-watch.providers.js';

const FEED_SUBSCRIPTION_MODES: readonly FeedSubscriptionMode[] = ['account', 'keyword', 'channel'];

export interface FeedWatchGraph {
  /** The watch graph's `graph_id` — user graphs declare it as their `triggers.event.from`. */
  readonly watchId: string;
  readonly subscriptions: readonly FeedSubscription[];
}

export interface FeedEmittedEvent {
  /** `feed.<source>.item`. */
  readonly event: string;
  /** The item id — the dispatch dedupeKey. */
  readonly dedupeKey: string;
  readonly subscriptionId: string;
  readonly item: FeedItem;
  /** The declared user graphs this event started. */
  readonly started: readonly DispatchedGraphTriggerRun[];
}

export interface FeedWatchOptions {
  /** Root whose `graphs/` declares the user graphs (`triggers.event`) this watch starts. */
  readonly graphRoot: string;
  /** The durable trigger registry root (dispatch leases). */
  readonly registryRoot: string;
  /** Graph run state root — also where the seen set persists. */
  readonly stateRoot: string;
  /** Source reader — default = a plain HTTP fetch; tests and sims inject fake devices. */
  readonly transport?: FeedTransport;
  /** Provider plugins — default = the built-in registrations (X · RSS · YouTube · GitHub). */
  readonly providers?: readonly FeedProviderPlugin[];
  readonly onSubscriptionError?: (subscription: FeedSubscription, error: unknown) => void;
}

/** A durable receipt per watch, source, subscription, and item. */
const feedWatchSeenPath = (stateRoot: string): string => join(stateRoot, 'loops', 'feed-watch-seen.sqlite');

/** Parse a watch graph yaml — `graph_id` plus `feed.subscriptions: [{ source, id, target, mode?, keyword? }]`. */
export function parseFeedWatchGraph(graphPath: string): FeedWatchGraph {
  const doc: unknown = parseYaml(readFileSync(graphPath, 'utf8'));
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`invalid feed watch graph: ${graphPath}`);
  const graph = doc as Record<string, unknown>;
  const watchId = typeof graph.graph_id === 'string' && graph.graph_id.trim() !== '' ? graph.graph_id : undefined;
  if (watchId === undefined) throw new Error(`feed watch graph requires graph_id: ${graphPath}`);
  const feed = graph.feed && typeof graph.feed === 'object' && !Array.isArray(graph.feed)
    ? graph.feed as Record<string, unknown>
    : undefined;
  const rows = feed && Array.isArray(feed.subscriptions) ? feed.subscriptions : undefined;
  if (rows === undefined) throw new Error(`feed watch graph requires feed.subscriptions: ${graphPath}`);
  const subscriptions = rows.map((row): FeedSubscription => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`invalid feed subscription: ${graphPath}`);
    const fields = row as Record<string, unknown>;
    const source = fields.source;
    if (typeof source !== 'string' || !(FEED_SOURCES as readonly string[]).includes(source))
      throw new Error(`feed subscription source must be one of ${FEED_SOURCES.join(' | ')}: ${JSON.stringify(source)}`);
    if (typeof fields.id !== 'string' || fields.id.trim() === '')
      throw new Error(`feed subscription requires id: ${graphPath}`);
    if (typeof fields.target !== 'string' || fields.target.trim() === '')
      throw new Error(`feed subscription requires target: ${graphPath}`);
    const mode = fields.mode;
    if (mode !== undefined && (typeof mode !== 'string' || !FEED_SUBSCRIPTION_MODES.includes(mode as FeedSubscriptionMode)))
      throw new Error(`feed subscription mode must be one of ${FEED_SUBSCRIPTION_MODES.join(' | ')}: ${JSON.stringify(mode)}`);
    return {
      source: source as FeedSource,
      id: fields.id,
      target: fields.target,
      ...(typeof mode === 'string' ? { mode: mode as FeedSubscriptionMode } : {}),
      ...(typeof fields.keyword === 'string' ? { keyword: fields.keyword } : {}),
    };
  });
  return { watchId, subscriptions };
}

/** One watch-graph poll: every subscribed source through its provider plugin → one feed.<source>.item
 *  event per unseen item (dedupeKey = item id) → the declared user graphs start through the shared
 *  trigger ingress. The same item seen twice (across polls or within one feed) → one event. */
export async function pollFeedWatch(
  watch: FeedWatchGraph,
  options: FeedWatchOptions,
): Promise<readonly FeedEmittedEvent[]> {
  const transport = options.transport ?? httpFeedTransport;
  const overrides = options.providers ? new Map(options.providers.map((plugin) => [plugin.source, plugin] as const)) : undefined;
  const resolveProvider = (source: FeedSource): FeedProviderPlugin => overrides?.get(source) ?? getFeedProvider(source);
  const path = feedWatchSeenPath(options.stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    db.exec('CREATE TABLE IF NOT EXISTS emitted (item_key TEXT PRIMARY KEY)');
    const seen = db.query('SELECT 1 FROM emitted WHERE item_key = ?');
    const record = db.query('INSERT OR IGNORE INTO emitted (item_key) VALUES (?)');
    const subscriptions = await Promise.all(watch.subscriptions.map(async (subscription) => {
      let items: readonly FeedItem[];
      try {
        items = await resolveProvider(subscription.source).poll(subscription, transport);
      } catch (error) {
        options.onSubscriptionError?.(subscription, error);
        return [];
      }
      // One slow graph must not delay a later event from the same response.
      const uniqueItems = new Map(items.map((item) => [item.id, item] as const));
      const deliveries = await Promise.all([...uniqueItems.values()].map(async (item): Promise<FeedEmittedEvent | undefined> => {
        const key = JSON.stringify([watch.watchId, subscription.source, subscription.id, item.id]);
        if (seen.get(key)) return;
        const event = feedItemEventType(subscription.source);
        try {
          const started = await dispatchSourceEventToDeclaredTargets({
            from: watch.watchId, on: event, dedupeKey: item.id, subscriptionId: subscription.id, payload: { item },
          }, { graphRoot: options.graphRoot, registryRoot: options.registryRoot, stateRoot: options.stateRoot });
          // An existing dispatch lease may belong to a run that still needs recovery.
          if (!started.every((run) => run.state !== undefined && run.state.status !== 'running')) return;
          if (record.run(key).changes) return { event, dedupeKey: item.id, subscriptionId: subscription.id, item, started };
        } catch (error) {
          options.onSubscriptionError?.(subscription, error);
        }
      }));
      return deliveries.filter((event) => event !== undefined);
    }));
    return subscriptions.flat();
  } finally { db.close(); }
}

/** The scheduled trigger tick discovers feed watch declarations in graphs/feed-watches. */
export async function tickFeedWatches(options: FeedWatchOptions): Promise<Array<{
  file: string; watchId?: string; emitted?: Array<{ event: string; dedupeKey: string }>;
  error?: string; errors?: Array<{ subscriptionId: string; error: string }>;
}>> {
  const directory = join(options.graphRoot, 'graphs', 'feed-watches');
  if (!existsSync(directory)) return [];
  const entries = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name));
  return Promise.all(entries.map(async (entry) => {
    const file = join(directory, entry.name);
    try {
      const watch = parseFeedWatchGraph(file);
      const errors: Array<{ subscriptionId: string; error: string }> = [];
      const events = await pollFeedWatch(watch, {
        ...options, onSubscriptionError(subscription, error) {
          errors.push({ subscriptionId: subscription.id, error: error instanceof Error ? error.message : String(error) });
          options.onSubscriptionError?.(subscription, error);
        },
      });
      const emitted = events.map(({ event, dedupeKey }) => ({ event, dedupeKey }));
      return { file, watchId: watch.watchId, emitted, ...(errors.length ? { errors } : {}) };
    } catch (error) {
      return { file, error: error instanceof Error ? error.message : String(error) };
    }
  }));
}
