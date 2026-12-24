import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { readPlay } from '../../../graph-v2/play/play.js';
import { loadWeavePlayPolicy } from '../../../graph-v2/play/policy.js';
import { assumptionsPath, handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import type { PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-WEAVE-PLAY-NODE-NEXT',
  title: 'Recorded screen Play: five edges, completion robustness, and a recipe repair proposal',
  async run(ctx) {
    const fixtures = join(import.meta.dir, '../../../graph-v2/play/fixtures');
    const doc = parse(readFileSync(join(fixtures, 'weave-screen-action.yaml'), 'utf8'));
    // The first action has a recovery route; the second still needs a recipe repair.
    doc.edges[0].map.failed = 'note-save';
    const yaml = stringify(doc);
    const root = join(ctx.universeRoot, `play-next-${ctx.seed}`);
    const policy = loadWeavePlayPolicy();
    const path = `/v1/graphs/${doc.graph.id}/play`;
    const sidecar = join(dirname(assumptionsPath(doc.graph.id, { root })), `${doc.graph.id}.screen.json`);
    mkdirSync(dirname(sidecar), { recursive: true });
    writeFileSync(sidecar, readFileSync(join(fixtures, 'weave-screen-action.screen.json')));
    const request = async (method: string, route: string, body?: unknown) => {
      const response = await handleWeavePlay(method, route, new Request(new URL(route, 'file:///'), {
        method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { root, policy });
      return { status: response.status, body: await response.json() as PlayResponse };
    };
    const response = await request('POST', path, { yaml, edges: { count: policy.edges.ledgerCount, seed: ctx.seed } });
    assert.equal(response.status, 200);
    assert.ok(response.body.ok);
    const { play, edges } = response.body;
    assert.equal(play.status, 'done');
    assert.ok(edges);
    assert.equal(edges.count, 5); // Board acceptance: five edges, from ledger_count in policy.
    const noteSaveFaults = edges.rows.filter(row => row.target === 'note-save');
    assert.ok(noteSaveFaults.length >= 1);
    for (const row of edges.rows) {
      assert.equal(row.status, row.target === 'note-save' ? 'failed' : 'done');
    }
    const expectedCompleted = edges.count - noteSaveFaults.length;
    assert.deepEqual(edges.robustness, { completed: expectedCompleted, total: 5, label: `Robustness ${expectedCompleted}/5` });
    assert.equal(edges.passed, 5); // Safe failure is not successful completion.
    assert.equal(edges.repairs?.length, noteSaveFaults.length);
    for (const repair of edges.repairs!) {
      assert.equal(repair.target, 'note-save');
      assert.match(repair.suggestion, /Replay this edge after repairing the recipe/);
      assert.equal(edges.rows.find(row => row.id === repair.scenario)?.playId, repair.playId);
      assert.equal(readPlay(root, repair.playId)?.status, 'failed');
    }
    for (const row of edges.rows) {
      const result = readPlay(root, row.playId);
      assert.ok(result);
      assert.equal(result.costUsd, 0);
      assert.equal(result.llmCalls.live, 0);
      if (row.status === 'done') assert.ok(result.outputs.some(output => output.kind === 'design'));
      assert.equal(result.universe, 'sim');
    }
    const past = await request('GET', `${path}/${play.playId}`);
    assert.ok(past.body.ok);
    assert.deepEqual(past.body.edges, edges);
    const refused = await request('POST', path, { yaml, universe: 'live', edges: { count: 5, seed: ctx.seed } });
    assert.equal(refused.body.ok, false);
    ctx.recorder.event('weave.play.robustness', { playId: play.playId, runId: play.runId,
      robustness: edges.robustness, rows: edges.rows, repairs: edges.repairs });
    return { ok: true };
  },
}];
