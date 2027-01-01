import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { readWeavePack } from '../../simkit/weave-pack.js';
import type { LLMProvider } from '../../../llm/types.js';
import { assumptionsPath, handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { recordLlmCassette } from '../../sim-llm-record.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-UNIT-SIM-DEVICE', title: 'The graph device runs a graph and observes its handler',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'device'); mkdirSync(dir, { recursive: true });
    const file = join(dir, 'graph.yaml'); writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
    writeFileSync(file, `graph_id: graph-device\nversion: 1\nentry_node: see\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: see, kind: gate, recipe: 'handler:sim-see', input: { value: hello }, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: see, on: outcome, map: { ok: done, fail: failed } }\n`);
    let observed: unknown;
    const run = await runGraph(file, { quiet: true, deps: { root: dir, inProcessHandlers: {
      'sim-see': async c => { observed = c.nodeInput; return { ok: true, outcome: 'ok' }; },
    } } });
    assert.equal(run.status, 'done'); assert.deepEqual(observed, { value: 'hello' });
    ctx.recorder.event('graph-device', { status: run.status, observed });
    return { ok: true };
  },
}, {
  id: 'GRAPH-BUILD-SIM-DEVICE',
  title: 'DSP supply refill through the real Weave Play simulation',
  async run(ctx) {
    const pack = readWeavePack(join(import.meta.dir, '../../worlds/packs/graph/weave-play-set.yaml'));
    const input = { ...pack, root: ctx.universeRoot, universe: 'sim' };
    const result = await playWeave(input);
    if (!result.ok) return { ok: false, reason: 'DSP Play refused', diff: result.error };
    const actual = {
      graph: result.play.graphId,
      status: result.play.status,
      nodes: result.play.steps.filter(s => s.type === 'node-enter').map(s => s.node),
      outputs: result.play.outputs.map(o => [o.node, o.contract, o.kind, o.body]),
      cost: result.play.costUsd,
      live: result.play.llmCalls.live,
      calls: result.detail.calls.map(c => [c.nodeId, c.key, c.ok]),
    };
    const expected = {
      graph: 'dsp-supply-refill', status: 'done',
      nodes: ['supply-watermark', 'supply-refill', 'done'],
      outputs: [['supply-refill', 'notify.channel@1', 'message', 'READY-1']],
      cost: 0, live: 0,
      calls: [['supply-watermark', 'extract.item@1', true], ['supply-refill', 'notify.channel@1', true]],
    };
    ctx.recorder.event('dsp.refill', { actual });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: 'DSP refill mismatch', diff: JSON.stringify({ actual, expected }) };
    return { ok: true };
  },
}, {

  id: 'GOAL-WEAVE-PLAY-LLM-CASSETTE-PROOF',
  title: 'Weave Play cassette replay and stub',
  async run(ctx) {
    const root = ctx.universeRoot;
    const yaml = readFileSync(join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8').replace('ok: approve-post', 'ok: notify');
    const assumptions = { apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: 'weave-play-demo', default: 'basic', sets: [{ name: 'basic', llm: 'replay', trigger: { url: 'https://example.test/post/1', text: 'A post worth reading' }, stubs: { 'extract.item@1': { result: { text: 'page 1: three facts about it' } } } }] };
    const path = '/v1/graphs/weave-play-demo/play';
    const play = async (body: object) => {
      const res = await handleWeavePlay('POST', path, new Request('http://daemon/x', { method: 'POST', body: JSON.stringify({ yaml, assumptions, ...body }) }), { root });
      return { status: res.status, body: await res.json() as any };
    };
    const missing = await play({});
    let calls = 0;
    const provider: LLMProvider = {
      name: 'scene-brain', defaultModel: 'scene', available: () => true,
      async *chat() { calls++; yield 'Recorded café\nline two'; },
    };
    const cassettePath = join(assumptionsPath('weave-play-demo', { root }), '..', 'weave-play-demo.llm.json');
    const nodeId = 'make'; // The lowered verb-make handler's node in this fixture.
    const recorded = await recordLlmCassette({ cassettePath, provider, wallNow: () => new Date('2026-01-01T00:00:00.000Z'), calls: [{ nodeId, messages: [{ role: 'user', content: 'summary\nA post worth reading\n"page 1: three facts about it"' }] }] });
    const replay = await play({});
    const negatives = await Promise.all([play({ universe: 'test' }), play({ from: 'no-such-node' }), play({ edges: { count: 100000, seed: 1 } })]);
    const actual = { missing: missing.body.play?.llmCalls, replay: replay.body.play?.llmCalls, body: replay.body.play?.outputs?.[0]?.body, recorded: recorded.results[0]?.text, calls, negatives: negatives.map(x => x.status) };
    const expected = { missing: { replayed: 0, stubbed: 1, live: 0 }, replay: { replayed: 1, stubbed: 0, live: 0 }, body: 'Recorded café\nline two', recorded: 'Recorded café\nline two', calls: 1, negatives: [400, 400, 400] };
    ctx.recorder.event('cassette', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'cassette scene mismatch', diff: JSON.stringify({ actual, expected }) };
  },
}];
