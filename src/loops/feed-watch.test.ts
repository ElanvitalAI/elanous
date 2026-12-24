import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listGraphRuns } from '../graph-runner/runner.js';
import { parseFeedWatchGraph, pollFeedWatch } from './feed-watch.js';
import { listFeedProviderSources, xFeedProvider, youtubeFeedProvider, type FeedTransport } from './feed-watch.providers.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function universe(): { root: string; graphs: string; state: string; registry: string } {
  const root = mkdtempSync(join(tmpdir(), 'feed-watch-'));
  roots.push(root);
  const graphs = join(root, 'graphs');
  mkdirSync(graphs, { recursive: true });
  writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
  return { root, graphs, state: join(root, 'state'), registry: join(root, 'registry') };
}

function writeUserGraph(dir: string, graphId: string, on: string): void {
  writeFileSync(join(dir, `${graphId}.yaml`), [
    `graph_id: ${graphId}`, 'version: 1', 'entry_node: done', 'terminal_nodes: [done]',
    'nodes:', '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', 'edges: []',
    'triggers:', `  event: { from: news-watch, on: ${on} }`, '',
  ].join('\n'));
}

function writeWatchGraph(dir: string): string {
  const path = join(dir, 'news-watch.yaml');
  writeFileSync(path, [
    'graph_id: news-watch', 'feed:', '  subscriptions:',
    '    - { source: rss, id: blog, target: fake://rss/blog }',
    '    - { source: x, id: search, target: fake://x/search, mode: keyword, keyword: launch }',
    '    - { source: youtube, id: chan, target: fake://yt/chan, mode: keyword, keyword: launch }',
    '    - { source: github, id: rel, target: fake://gh/releases }', '',
  ].join('\n'));
  return path;
}

const rss = (ids: string[]): string =>
  `<rss><channel>${ids.map((id) => `<item><guid>${id}</guid><title>Post ${id}</title><link>https://example.test/${id}</link></item>`).join('')}</channel></rss>`;

function fakeTransport(bodies: Record<string, string>): FeedTransport {
  return { fetch: async (target) => {
    const body = bodies[target];
    if (body === undefined) throw new Error(`unknown fake target: ${target}`);
    return body;
  } };
}

describe('FEED-WATCH-GRAPH watch graph polling', () => {
  test('four provider plugins are registered', () => {
    expect(listFeedProviderSources()).toEqual(['github', 'rss', 'x', 'youtube']);
  });

  test('native X account and keyword requests and YouTube channel and keyword requests use provider API response shapes', async () => {
    const requests: Array<[string, string | undefined]> = [];
    const transport: FeedTransport = { async fetch(target, credential) {
      requests.push([target, credential]);
      switch (new URL(target).pathname) {
        case '/2/users/by/username/example': return '{"data":{"id":"123","username":"example"}}';
        case '/2/users/123/tweets': return '{"data":[{"id":"456","text":"A post","created_at":"2026-12-12T00:00:00Z"}]}';
        case '/2/tweets/search/recent': return '{"data":[{"id":"789","text":"Launch"}]}';
        case '/feeds/videos.xml': return '<feed><entry><id>yt:video:v1</id><title>R&amp;D</title></entry></feed>';
        case '/youtube/v3/search': return '{"items":[{"id":{"kind":"youtube#video","videoId":"v1"},"snippet":{"title":"R&D"}}]}';
        default: throw new Error('Unexpected provider request');
      }
    } };
    const account = await xFeedProvider.poll({ source: 'x', id: 'account', mode: 'account', target: '@example' }, transport);
    const posts = await xFeedProvider.poll({ source: 'x', id: 'query', mode: 'keyword', target: 'from:example launch' }, transport);
    const channel = await youtubeFeedProvider.poll({ source: 'youtube', id: 'channel', mode: 'channel', target: 'UC123' }, transport);
    const videos = await youtubeFeedProvider.poll({ source: 'youtube', id: 'query', mode: 'keyword', target: 'R&D' }, transport);
    expect(requests).toEqual([
      ['https://api.x.com/2/users/by/username/example', 'x'],
      ['https://api.x.com/2/users/123/tweets?tweet.fields=created_at', 'x'],
      ['https://api.x.com/2/tweets/search/recent?tweet.fields=created_at&query=from%3Aexample+launch', 'x'],
      ['https://www.youtube.com/feeds/videos.xml?channel_id=UC123', undefined],
      ['https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&order=date&q=R%26D', 'youtube'],
    ]);
    expect(account[0]).toEqual({ id: '456', title: 'A post', url: 'https://x.com/i/web/status/456', publishedAt: '2026-12-12T00:00:00Z' });
    expect(posts.map(({ id }) => id)).toEqual(['789']);
    expect(channel.map(({ id, title }) => [id, title])).toEqual([['yt:video:v1', 'R&D']]);
    expect(videos.map(({ id, title }) => [id, title])).toEqual([['yt:video:v1', 'R&D']]);
  });

  test('each subscribed source emits feed.<source>.item with dedupeKey = item id and starts its user graph', async () => {
    const u = universe();
    const watch = parseFeedWatchGraph(writeWatchGraph(u.graphs));
    for (const [graphId, on] of [['on-rss', 'feed.rss.item'], ['on-x', 'feed.x.item'], ['on-yt', 'feed.youtube.item'], ['on-gh', 'feed.github.item']] as const)
      writeUserGraph(u.graphs, graphId, on);
    const transport = fakeTransport({
      'fake://rss/blog': rss(['a&amp;b']),
      'fake://x/search': '{"data":[{"id":"x-1","text":"Launch today"},{"id":"x-2","text":"Other news"}]}',
      'fake://yt/chan': '<feed><entry><id>yt:video:v1</id><title>&#76;aunch day</title></entry><entry><id>yt:video:v2</id><title>Vlog</title></entry></feed>',
      'fake://gh/releases': '[{"id":42,"tag_name":"v1.2.0","html_url":"https://example.test/r"}]',
    });
    const events = await pollFeedWatch(watch, { graphRoot: u.root, registryRoot: u.registry, stateRoot: u.state, transport });
    expect(events.map((e) => [e.event, e.dedupeKey])).toEqual([
      ['feed.rss.item', 'a&b'],
      ['feed.x.item', 'x-1'],
      ['feed.youtube.item', 'yt:video:v1'],
      ['feed.github.item', '42'],
    ]);
    const runs = listGraphRuns(u.state).runs;
    for (const graphId of ['on-rss', 'on-x', 'on-yt', 'on-gh'])
      expect(runs.filter((r) => r.graphId === graphId && r.status === 'done').length).toBe(1);
  });

  test('U1: 3 items with one repeated across polls → 3 events → 3 user-graph runs (E1: same item twice → one event)', async () => {
    const u = universe();
    const watchPath = join(u.graphs, 'news-watch.yaml');
    writeFileSync(watchPath, 'graph_id: news-watch\nfeed:\n  subscriptions:\n    - { source: rss, id: blog, target: fake://rss/blog }\n');
    writeUserGraph(u.graphs, 'digest', 'feed.rss.item');
    const watch = parseFeedWatchGraph(watchPath);
    const opts = { graphRoot: u.root, registryRoot: u.registry, stateRoot: u.state };
    const first = await pollFeedWatch(watch, { ...opts, transport: fakeTransport({ 'fake://rss/blog': rss(['a', 'b']) }) });
    const second = await pollFeedWatch(watch, { ...opts, transport: fakeTransport({ 'fake://rss/blog': rss(['b', 'c', 'c']) }) });
    expect(first.map((e) => e.dedupeKey)).toEqual(['a', 'b']);
    expect(second.map((e) => e.dedupeKey)).toEqual(['c']);
    expect(listGraphRuns(u.state).runs.filter((r) => r.graphId === 'digest').length).toBe(3);
  });

  test('RSS item IDs are local to each subscription, including the graph dispatch binding', async () => {
    const u = universe();
    writeUserGraph(u.graphs, 'digest', 'feed.rss.item');
    const watch = { watchId: 'news-watch', subscriptions: [
      { source: 'rss', id: 'east', target: 'fake://rss/east' },
      { source: 'rss', id: 'west', target: 'fake://rss/west' },
    ] } as const;
    const transport = fakeTransport({
      'fake://rss/east': '<rss><channel><item><guid>1</guid><title>East story</title></item></channel></rss>',
      'fake://rss/west': '<rss><channel><item><guid>1</guid><title>West story</title></item></channel></rss>',
    });
    const options = { graphRoot: u.root, registryRoot: u.registry, stateRoot: u.state, transport };
    const first = await pollFeedWatch(watch, options);
    expect(first.map((e) => [e.subscriptionId, e.dedupeKey, e.item.title])).toEqual([
      ['east', '1', 'East story'], ['west', '1', 'West story'],
    ]);
    expect(first.map((e) => e.started[0]?.state?.input)).toEqual([
      { item: { id: '1', title: 'East story', url: '', publishedAt: '' } },
      { item: { id: '1', title: 'West story', url: '', publishedAt: '' } },
    ]);
    expect(await pollFeedWatch(watch, options)).toEqual([]);
    expect(listGraphRuns(u.state).runs.filter((r) => r.graphId === 'digest')).toHaveLength(2);
  });
});
