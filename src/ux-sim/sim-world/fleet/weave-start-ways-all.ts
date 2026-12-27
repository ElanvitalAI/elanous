// Event declarations must not stay stale when a same-size file is replaced with its timestamp preserved.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { dispatchGraphEventToDeclaredTargets } from '../../../loops/graph-trigger-dispatch.js';
import { graphWebhookEntries } from '../../../workflow-runtime/triggers/registry.js';
import { createScheduleSource } from '../../../workflow-runtime/triggers/schedule-source.js';
import { graphTick } from '../../../graph-runner/graph-tick.js';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

const SOURCE = 'source';
const TARGET = 'target';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-START-WAYS-ALL',
  title: 'Graph event starts follow changed declarations',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'graphs'), path = join(dir, 'target.yaml');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
    const graph = (on: string) => `graph_id: target\nversion: 1\ntriggers:\n  event: { from: source, on: ${on} }\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n`;
    writeFileSync(path, graph('demo.old'));
    const fixed = new Date('2026-01-01T00:00:00Z'); utimesSync(path, fixed, fixed);
    const event = { graphId: SOURCE, runId: 'source-run', eventId: 'event-1', sequence: 1, type: 'demo.new', emittedAt: '2026-01-01T00:00:00Z', source: { kind: 'runner' as const } };
    const options = { graphRoot: root, registryRoot: root, stateRoot: root };
    assert.equal((await dispatchGraphEventToDeclaredTargets(event, options)).length, 0);
    const before = statSync(path); writeFileSync(path, graph('demo.new')); utimesSync(path, before.atime, before.mtime);
    const first = await dispatchGraphEventToDeclaredTargets(event, options);
    assert.equal(first[0]?.state?.status, 'done', 'edited declaration starts a weave');
    await dispatchGraphEventToDeclaredTargets(event, options);
    assert.equal(listGraphRuns(root).runs.filter(run => run.graphId === TARGET).length, 1, 'redelivery starts one run');
    // Schedule through the actual subscription and tick; the completion must route to the next weave.
    const scheduled = join(dir, 'scheduled.yaml');
    writeFileSync(scheduled, `apiVersion: elanous.dev/graph/v2
graph: { id: scheduled, version: 1.0.0, layer: flow, purpose: schedule start }
triggers: { schedule: { type: cron, cron: '0 15 * * *' } }
entry: step
nodes:
  - { id: step, type: gate }
edges:
  - { from: step, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`);
    writeFileSync(join(dir, 'follow.yaml'), `apiVersion: elanous.dev/graph/v2
graph: { id: follow, version: 1.0.0, layer: flow, purpose: follow completion }
loop: { trigger: { events: ['weave:scheduled.done'] } }
entry: step
nodes:
  - { id: step, type: gate }
edges:
  - { from: step, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`);
    let fire: (() => Promise<void>) | undefined;
    const ticks: Array<{ action: string; status?: string }> = [];
    const source = createScheduleSource({ now: () => Date.parse('2026-11-17T15:00:00Z'), cronSchedule: (_expr, cb) => {
      fire = () => Promise.resolve(cb()); return { stop() {} };
    } });
    source.subscribeGraph(scheduled, async occurrence => {
      const at = new Date(occurrence.scheduledAt).toISOString();
      ticks.push(await graphTick(scheduled, { startIfIdle: true, registryRoot: root, deps: { root },
        triggerId: `schedule:${occurrence.nodeId}`, dedupeKey: `${occurrence.nodeId}@${at}`,
        input: { schedule: { nodeId: occurrence.nodeId, scheduledAt: at } } }));
    });
    await source.start();
    try { assert.ok(fire); await fire(); await fire(); } finally { await source.stop(); }
    assert.deepEqual(ticks.map(tick => [tick.action, tick.status]), [['started', 'done'], ['idle', 'done']]);
    assert.deepEqual(listGraphRuns(root).runs.map(run => [run.graphId, run.status]).sort(),
      [['follow', 'done'], ['scheduled', 'done'], ['target', 'done']]);
    // Promised result: a v2 graph with graph.id (and no top-level graph_id) registers its webhook under graph:<id>, never graph:undefined.
    const webhooked = join(dir, 'webhooked.yaml');
    writeFileSync(webhooked, `apiVersion: elanous.dev/graph/v2
graph: { id: webhooked, version: 1.0.0, layer: flow, purpose: webhook start }
triggers: { webhook: { method: POST, path: /hooks/webhooked } }
entry: step
nodes:
  - { id: step, type: gate }
edges:
  - { from: step, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`);
    const webhookEntries = graphWebhookEntries(parseYaml(readFileSync(webhooked, 'utf8')));
    assert.deepEqual(
      webhookEntries.map(entry => [entry.workflowName, entry.nodeId, entry.trigger.path]),
      [['graph:webhooked', ['webhook', '0'].join(':'), '/hooks/webhooked']],
    );
    ctx.recorder.event('event-start', { result: 'done', runs: 1 });
    return { ok: true };
  },
}];
