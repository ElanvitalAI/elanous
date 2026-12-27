import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createGraphEventBus } from './graph-events.js';
import { runGraph } from './runner.js';
import { releasePublishedHandler } from './release-published-handler.js';

const graph = parse(readFileSync(join(import.meta.dir, '../../graphs/release/release-loop.yaml'), 'utf8'));

test('release event is emitted only after successful npm publication', async () => {
  const edge = graph.edges.find((e: { from: string }) => e.from === 'npm-publish');
  expect(edge.map).toEqual({ ok: 'release-published-event', fail: 'traffic-failed-restore', error: 'traffic-failed-restore' });
  const node = graph.nodes.find((n: { node_id: string }) => n.node_id === 'release-published-event');
  expect(node.recipe).toBe('handler:release-published');
  expect(node.emits).toEqual(['release.published']);
  const root = mkdtempSync(join(tmpdir(), 'release-published-'));
  try {
    const graphs = join(root, 'graphs'); mkdirSync(graphs);
    writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
    const file = join(graphs, 'release.yaml');
    writeFileSync(file, `graph_id: demo-release\nversion: 1\nentry_node: npm-publish\nterminal_nodes: [done]\nnodes:\n  - { node_id: npm-publish, kind: gate, recipe: 'handler:fixture-npm', max_visits: 1 }\n  - { node_id: published, kind: gate, recipe: 'handler:release-published', max_visits: 1, emits: [release.published] }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: npm-publish, on: outcome, map: { ok: published } }\n  - { from: published, on: outcome, map: { ok: done } }\n`);
    const bus = createGraphEventBus(); bus.registerType('release.published');
    const events: unknown[] = []; bus.subscribe(event => { if (event.type === 'release.published') events.push(event); });
    const state = await runGraph(file, { madeByUs: true, runId: 'r1', eventBus: bus, graphEventTriggerRoot: root, deps: { root, inProcessHandlers: { 'fixture-npm': () => ({ ok: true, outcome: 'ok', result: { outcome: 'ok', npm: 'published' } }) } }, input: { version: '1.2.3' } });
    expect(state.status).toBe('done');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'release.published', data: { releaseRunId: 'r1', version: '1.2.3' } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('publication event exposes stable version but no release notes or private inputs', async () => {
  const events: Array<Record<string, unknown> | undefined> = [];
  const ctx = { graphId: 'release-loop', runId: 'r1', nodeId: 'published', input: { version: '1.2.3', privateNote: 'never publish' },
    outputs: { publish: { showcaseFeatures: ['Open drafts'], secret: 'never publish' }, 'npm-publish': { outcome: 'ok', npm: 'published' } },
    emitEvent: async (_type: string, data?: Readonly<Record<string, unknown>>) => { events.push(data); return {} as never; } };
  expect((await releasePublishedHandler(ctx)).outcome).toBe('ok');
  expect(events[0]).toEqual({ releaseRunId: 'r1', version: '1.2.3' });
  for (const version of ['', '1.2.3-rc.1', '../private']) {
    await releasePublishedHandler({ ...ctx, input: { ...ctx.input, version } });
    expect(events.at(-1)).toEqual({ releaseRunId: 'r1' });
  }
});

test('unconfirmed npm publication does not announce a film trigger', async () => {
  const events: unknown[] = [];
  const ctx = { graphId: 'release-loop', runId: 'r1', nodeId: 'published', input: { version: '1.2.3' },
    outputs: { 'npm-publish': {} as Record<string, unknown> },
    emitEvent: async (_type: string, data?: Readonly<Record<string, unknown>>) => { events.push(data); return {} as never; } };
  for (const receipt of [{ outcome: 'ok', npm: 'staged-not-visible' }, { outcome: 'unknown' }, {}, { outcome: 'fail', npm: 'published' }]) {
    await releasePublishedHandler({ ...ctx, outputs: { 'npm-publish': receipt } });
    expect(events).toEqual([]);
  }
  await releasePublishedHandler({ ...ctx, outputs: { 'npm-publish': { outcome: 'ok', npm: 'already-published' } } });
  expect(events).toEqual([{ releaseRunId: 'r1', version: '1.2.3' }]);
});
