// FEED-WATCH-GRAPH — provider plugins: one poll interface, four built-in registrations
// (X account/keyword · RSS · YouTube channel/keyword · GitHub releases) that a watch graph
// (src/loops/feed-watch.ts) polls subscribed sources through.
//
// 세 얼굴: 관측 = poll(subscription) → items ⊕ the transport body it read / 판단 근거 = the item
//          id each provider parsed / 수복과 인계 = a failed poll throws to the watch tick, which
//          retries on the next poll — no item is lost while the seen set only grows on emit.

import { XMLParser } from 'fast-xml-parser';

export type FeedSource = 'x' | 'rss' | 'youtube' | 'github';
export const FEED_SOURCES: readonly FeedSource[] = ['x', 'rss', 'youtube', 'github'];
export type FeedSubscriptionMode = 'account' | 'keyword' | 'channel';

/** `feed.<source>.item` — the event a watch graph emits per unseen item of a subscribed source. */
export const feedItemEventType = (source: FeedSource): string => `feed.${source}.item`;

export interface FeedItem {
  /** The item id — the watch graph's dedupeKey. */
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly publishedAt: string;
}

export interface FeedSubscription {
  /** Which provider plugin polls this source. */
  readonly source: FeedSource;
  /** Subscription key — the seen set is per (source, subscription id). */
  readonly id: string;
  /** Feed URL, X username/user ID, YouTube channel ID, or a keyword query. */
  readonly target: string;
  /** `account` (X) · `channel` (YouTube) · `keyword` (X/YouTube keyword subscriptions). */
  readonly mode?: FeedSubscriptionMode;
  /** Override the query inferred from target, or filter titles when using a feed URL. */
  readonly keyword?: string;
}

/** Network boundary. Credentials are resolved by the live transport, never put in watch YAML. */
export interface FeedTransport {
  fetch(target: string, credential?: 'x' | 'youtube'): Promise<string>;
}

export const httpFeedTransport: FeedTransport = {
  async fetch(target, credential) {
    const url = new URL(target);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Feed URLs must use HTTP or HTTPS');
    const headers = new Headers();
    if (credential === 'x' && url.origin === 'https://api.x.com') {
      const token = process.env.X_BEARER_TOKEN;
      if (!token) throw new Error('X subscriptions require X_BEARER_TOKEN');
      headers.set('Authorization', `Bearer ${token}`);
    } else if (credential === 'youtube' && url.origin === 'https://www.googleapis.com') {
      const key = process.env.YOUTUBE_API_KEY;
      if (!key) throw new Error('YouTube keyword subscriptions require YOUTUBE_API_KEY');
      headers.set('X-Goog-Api-Key', key);
    } else if (credential) {
      throw new Error('Feed credentials require the provider API origin');
    }
    const response = await fetch(url, {
      headers, redirect: credential ? 'error' : 'follow', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Feed request failed with HTTP ${response.status}`);
    return response.text();
  },
};

export interface FeedProviderPlugin {
  readonly source: FeedSource;
  /** Poll one subscribed source and return its items — the watch graph dedupes on the item id. */
  poll(subscription: FeedSubscription, transport: FeedTransport): Promise<readonly FeedItem[]>;
}

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const firstText = (...values: ReadonlyArray<string | undefined>): string =>
  values.find((value) => value !== undefined && value.trim() !== '') ?? '';

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : value === undefined ? [] : [value];
const xmlText = (value: unknown): string | undefined => str(value) ?? str(record(value)['#text']);
const xml = new XMLParser({ ignoreAttributes: false, parseTagValue: false, removeNSPrefix: true, htmlEntities: true });

/** Parse RSS and Atom with decoded XML text, while keeping IDs as strings. */
export function parseFeedItems(body: string): readonly FeedItem[] {
  if (/<!DOCTYPE\b/i.test(body)) throw new Error('Feed XML must not contain a DOCTYPE');
  const doc = record(xml.parse(body));
  const feed = record(doc.feed);
  const rssChannel = record(record(doc.rss).channel);
  if (!Object.hasOwn(doc, 'feed') && !Object.hasOwn(doc, 'rss')) throw new Error('Expected an RSS or Atom feed');
  return [...list(rssChannel.item), ...list(feed.entry)].flatMap((row): FeedItem[] => {
    const item = record(row);
    const links = list(item.link);
    const alternate = links.find((link) => record(link)['@_rel'] === 'alternate');
    const link = alternate ?? links[0];
    const url = firstText(xmlText(link), str(record(link)['@_href']));
    const id = firstText(xmlText(item.guid), xmlText(item.id), url);
    return id ? [{
      id, url, title: firstText(xmlText(item.title)),
      publishedAt: firstText(xmlText(item.pubDate), xmlText(item.published), xmlText(item.updated)),
    }] : [];
  });
}

/** JSON feed bodies (X timelines, GitHub releases) → items, tolerating each source's key aliases. */
export const parseJsonFeedItems = (body: string): readonly FeedItem[] => {
  const parsed: unknown = JSON.parse(body);
  const envelope = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  const rows: readonly unknown[] = Array.isArray(parsed) ? parsed
    : Array.isArray(envelope.items) ? envelope.items
    : Array.isArray(envelope.data) ? envelope.data : [];
  return rows.flatMap((row): FeedItem[] => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return [];
    const fields = row as Record<string, unknown>;
    const numericId = typeof fields.id === 'number' && Number.isSafeInteger(fields.id) ? String(fields.id) : undefined;
    const id = firstText(str(fields.id_str), str(fields.id), numericId, str(fields.guid), str(fields.tag_name));
    if (id === '') return [];
    return [{
      id,
      title: firstText(str(fields.title), str(fields.name), str(fields.tag_name), str(fields.text)),
      url: firstText(str(fields.html_url), str(fields.url), str(fields.link)),
      publishedAt: firstText(str(fields.publishedAt), str(fields.published_at), str(fields.created_at), str(fields.updated)),
    }];
  });
};

/** Keyword subscriptions only see items whose title contains the keyword (case-insensitive). */
const keywordFiltered = (items: readonly FeedItem[], keyword?: string): readonly FeedItem[] =>
  keyword === undefined || keyword.trim() === ''
    ? items
    : items.filter((item) => item.title.toLowerCase().includes(keyword.trim().toLowerCase()));

export const rssFeedProvider: FeedProviderPlugin = {
  source: 'rss',
  poll: (subscription, transport) => transport.fetch(subscription.target).then(parseFeedItems),
};

const isFeedUrl = (target: string): boolean => /^[a-z][a-z\d+.-]*:\/\//i.test(target);
const keywordFor = (subscription: FeedSubscription): string => subscription.keyword?.trim() || subscription.target.trim();

export const xFeedProvider: FeedProviderPlugin = {
  source: 'x',
  async poll(subscription, transport) {
    if (isFeedUrl(subscription.target)) {
      return keywordFiltered(parseJsonFeedItems(await transport.fetch(subscription.target)), subscription.keyword);
    }
    let path: string;
    if (subscription.mode === 'keyword') {
      path = '/2/tweets/search/recent';
    } else {
      const account = subscription.target.trim().replace(/^@/, '');
      if (!/^\w+$/.test(account)) throw new Error('X account subscriptions require a user ID or username');
      const profile = /^\d+$/.test(account) ? { id: account } : record(record(JSON.parse(await transport.fetch(
        `https://api.x.com/2/users/by/username/${encodeURIComponent(account)}`, 'x',
      ))).data);
      const id = str(profile.id);
      if (!id || !/^\d+$/.test(id)) throw new Error('X account lookup returned no user ID');
      path = `/2/users/${id}/tweets`;
    }
    const url = new URL(path, 'https://api.x.com');
    url.searchParams.set('tweet.fields', 'created_at');
    if (subscription.mode === 'keyword') url.searchParams.set('query', keywordFor(subscription));
    return parseJsonFeedItems(await transport.fetch(url.href, 'x')).map((item) => ({
      ...item, url: item.url || `https://x.com/i/web/status/${item.id}`,
    }));
  },
};

export const youtubeFeedProvider: FeedProviderPlugin = {
  source: 'youtube',
  async poll(subscription, transport) {
    if (isFeedUrl(subscription.target)) {
      return keywordFiltered(parseFeedItems(await transport.fetch(subscription.target)), subscription.keyword);
    }
    if (subscription.mode === 'keyword') {
      const url = new URL('https://www.googleapis.com/youtube/v3/search');
      url.search = new URLSearchParams({ part: 'snippet', type: 'video', order: 'date', q: keywordFor(subscription) }).toString();
      const response = record(JSON.parse(await transport.fetch(url.href, 'youtube')));
      return list(response.items).flatMap((row): FeedItem[] => {
        const result = record(row);
        const videoId = str(record(result.id).videoId);
        const snippet = record(result.snippet);
        return videoId ? [{
          id: `yt:video:${videoId}`, title: str(snippet.title) ?? '',
          url: `https://www.youtube.com/watch?v=${videoId}`, publishedAt: str(snippet.publishedAt) ?? '',
        }] : [];
      });
    }
    const url = new URL('https://www.youtube.com/feeds/videos.xml');
    url.searchParams.set('channel_id', subscription.target.trim());
    return parseFeedItems(await transport.fetch(url.href));
  },
};

export const githubFeedProvider: FeedProviderPlugin = {
  source: 'github',
  poll: (subscription, transport) => transport.fetch(subscription.target).then(parseJsonFeedItems),
};

const plugins = new Map<FeedSource, FeedProviderPlugin>();

/** Register (or replace) a provider plugin — the four built-ins are registered at load. */
export const registerFeedProvider = (plugin: FeedProviderPlugin): void => { plugins.set(plugin.source, plugin); };

export const getFeedProvider = (source: FeedSource): FeedProviderPlugin => {
  const plugin = plugins.get(source);
  if (!plugin) throw new Error(`no feed provider plugin registered for source: ${source}`);
  return plugin;
};

export const listFeedProviderSources = (): readonly FeedSource[] => [...plugins.keys()].sort();

for (const plugin of [rssFeedProvider, xFeedProvider, youtubeFeedProvider, githubFeedProvider]) {
  registerFeedProvider(plugin);
}
