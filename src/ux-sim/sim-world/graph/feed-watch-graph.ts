// FEED-WATCH-GRAPH — a watch graph polls subscribed sources (X · RSS · YouTube · GitHub releases) through provider
// plugins against fake source devices in ctx.universeRoot, emits feed.<source>.item (dedupeKey = item id), and the
// declared user graphs start through the shared trigger ingress (runGraph). Expected values are independent literals.
//   eln --test sim run graph/FEED-WATCH-GRAPH --cell FEED-WATCH-GRAPH
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import { tickFeedWatches } from '../../../loops/feed-watch.js';
import type { FeedTransport } from '../../../loops/feed-watch.providers.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (diff: string, reason: string): SimWorldScenarioOutcome => ({ ok: false, diff, reason });

const rss = (ids: readonly string[]): string =>
  `<rss><channel>${ids.map((id) => `<item><guid>${id}</guid><title>Post ${id}</title></item>`).join('')}</channel></rss>`;

function userGraph(graphsDir: string, graphId: string, on: string): void {
  writeFileSync(join(graphsDir, `${graphId}.yaml`), [
    `graph_id: ${graphId}`, 'version: 1', 'entry_node: done', 'terminal_nodes: [done]',
    'nodes:', '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', 'edges: []',
    'triggers:', `  event: { from: sim-watch, on: ${on} }`, '',
  ].join('\n'));
}

/** Fake source device: each target answers the body of the current poll tick. */
function fakeSources(ticks: ReadonlyArray<Record<string, string>>): { transport: FeedTransport; next(): void } {
  let tick = 0;
  return {
    transport: { fetch: async (target) => {
      const body = ticks[tick]?.[target];
      if (body === undefined) throw new Error(`fake source has no body for ${target} at tick ${tick}`);
      return body;
    } },
    next: () => { tick += 1; },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FEED-WATCH-GRAPH',
    title: 'Watch graph polls 4 feed providers, emits feed.<source>.item (dedupeKey = item id), starts user graphs',
    async run(ctx) {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`, ctx.engine);
      const graphsDir = join(root, 'graphs');
      const stateRoot = join(root, 'state');
      const registryRoot = join(root, 'registry');
      mkdirSync(graphsDir, { recursive: true });
      writeFileSync(join(graphsDir, 'recipes.yaml'), '{}\n');
      const watchesDir = join(graphsDir, 'feed-watches');
      mkdirSync(watchesDir);
      const watchPath = join(watchesDir, 'sim-watch.yaml');
      writeFileSync(watchPath, [
        'graph_id: sim-watch', 'feed:', '  subscriptions:',
        '    - { source: rss, id: blog, target: fake://rss/blog }',
        '    - { source: x, id: acct, target: fake://x/acct, mode: account }',
        '    - { source: youtube, id: chan, target: fake://yt/chan, mode: channel }',
        '    - { source: github, id: rel, target: fake://gh/releases }', '',
      ].join('\n'));
      userGraph(graphsDir, 'on-rss', 'feed.rss.item');
      userGraph(graphsDir, 'on-x', 'feed.x.item');
      userGraph(graphsDir, 'on-youtube', 'feed.youtube.item');
      userGraph(graphsDir, 'on-github', 'feed.github.item');

      const quiet = { 'fake://x/acct': '[]', 'fake://yt/chan': '<feed></feed>', 'fake://gh/releases': '[]' };
      const sources = fakeSources([
        { ...quiet, 'fake://rss/blog': rss(['r1', 'r2']), 'fake://x/acct': JSON.stringify([{ id_str: 'x-1', text: 'hi' }]),
          'fake://yt/chan': '<feed><entry><id>yt:video:v1</id><title>Clip</title></entry></feed>',
          'fake://gh/releases': JSON.stringify([{ id: 42, tag_name: 'v1.0.0' }]) },
        { ...quiet, 'fake://rss/blog': rss(['r2', 'r3']) },
      ]);
      const opts = { graphRoot: root, registryRoot, stateRoot, transport: sources.transport };
      const [firstTick] = await tickFeedWatches(opts);
      sources.next();
      const [secondTick] = await tickFeedWatches(opts);
      const first = firstTick?.emitted;
      const second = secondTick?.emitted;
      if (!first || !second) return fail('Feed watch tick failed', firstTick?.error ?? secondTick?.error ?? 'Watch declaration was not discovered');

      const gotFirst = first.map((e) => `${e.event}=${e.dedupeKey}`).join(',');
      const wantFirst = 'feed.rss.item=r1,feed.rss.item=r2,feed.x.item=x-1,feed.youtube.item=yt:video:v1,feed.github.item=42';
      if (gotFirst !== wantFirst) return fail(`poll 1: ${gotFirst}`, `poll 1 events != ${wantFirst}`);
      const gotSecond = second.map((e) => `${e.event}=${e.dedupeKey}`).join(',');
      if (gotSecond !== 'feed.rss.item=r3') return fail(`poll 2: ${gotSecond}`, 'repeated item r2 was emitted again (want only r3)');

      const runs = listGraphRuns(stateRoot).runs.filter((r) => r.status === 'done');
      const want: Record<string, number> = { 'on-rss': 3, 'on-x': 1, 'on-youtube': 1, 'on-github': 1 };
      for (const [graphId, count] of Object.entries(want)) {
        const got = runs.filter((r) => r.graphId === graphId).length;
        if (got !== count) return fail(`${graphId}: ${got} done runs`, `user graph ${graphId} want ${count} runs`);
      }
      ctx.recorder.event('feed-watch:seed', { seed: ctx.seed, engine: ctx.engine, poll1: first.length, poll2: second.length, runs: runs.length });
      return { ok: true };
    },
  },
];
