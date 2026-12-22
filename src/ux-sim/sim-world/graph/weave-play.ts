// WEAVE-PLAY scene (0.4.13 · WEAVE-PLAY-CORE ⊕ ASSUMPTIONS ⊕ LIVE-EDIT ⊕ EDGE-GEN M0) — the Play door end to end through
// the real daemon handler (src/nexus/api/weave-play-api.ts) over the example weave (trigger → extract → make → judge → notify).
// P1 whole Play · P2 partial Play · P3 breakpoint · P4 live edit · P5 set switch · P6 edge table determinism · P7 outside 0 ·
// negatives (old-version recording as a partial-Play source · test universe · unknown from · count over cap). Each seed changes the trigger and the edge seed.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { pinActiveGraph, seedCanvasGraph } from '../../../graph-v2/author/apply-history.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES, type PlayAssumptionsDoc, type PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import type { SimWorldScenario } from '../types.js';

const FIX = join(import.meta.dir, '..', '..', '..', 'graph-v2', 'play', 'fixtures');
const GRAPH = 'weave-play-demo';
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY',
  title: 'Weave Play: whole · partial · breakpoint · live edit · assumption sets · edge table · outside effects 0',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'weave-play-scene-'));
    const realFetch = globalThis.fetch;
    let network = 0;
    globalThis.fetch = (async () => { network++; throw new Error('network is closed in the sim universe'); }) as unknown as typeof fetch;
    try {
      const draft = readFileSync(join(FIX, `${GRAPH}.yaml`), 'utf8');
      const yaml = draft
        .replace('ok: notify', 'ok: approve-post')
        .replace('edges:', [
          '  - id: approve-post',
          '    type: hitl',
          '    hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] }',
          'edges:',
          '  - { from: approve-post, on: outcome, map: { approved: notify, rejected: done } }',
        ].join('\n'));
      const doc = parseYaml(readFileSync(join(FIX, `${GRAPH}.play.yaml`), 'utf8')) as PlayAssumptionsDoc;
      const trigger = { url: `https://example.test/post/${ctx.seed}`, text: `A post worth reading #${ctx.seed}` };
      const assumptions: PlayAssumptionsDoc = { ...doc, sets: doc.sets.map(set => ({ ...set, trigger })) };
      const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: PlayResponse & Record<string, unknown> }> => {
        const res = await handleWeavePlay(method, path, new Request('http://daemon/x', { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { root });
        return { status: res.status, json: await res.json() as PlayResponse & Record<string, unknown> };
      };
      const play = async (body: Record<string, unknown>) => {
        const r = await call('POST', WEAVE_PLAY_ROUTES.play(GRAPH), body);
        if (!r.json.ok) throw new Error(`play refused: ${r.json.error}`);
        return r.json;
      };
      const seeded = seedCanvasGraph(yaml, { by: 'scene', why: 'weave play scene' }, { root });
      if (!seeded.ok) return { ok: false, reason: 'seed failed', diff: JSON.stringify(seeded) };
      const storedBefore = sha(pinActiveGraph(GRAPH, { root })!.yaml);
      if ((await call('PUT', WEAVE_PLAY_ROUTES.assumptions(GRAPH), assumptions)).status !== 200) return { ok: false, reason: 'assumptions PUT refused', diff: 'PUT /play/assumptions did not answer 200' };
      const enters = (r: Extract<PlayResponse, { ok: true }>) => r.play.steps.filter(s => s.type === 'node-enter').map(s => (s as { node: string }).node);

      // Stored graphs must stop at a real approval. Exercise the editor's unsaved draft
      // in the closed sim universe for the full run, breakpoint and failure paths.
      const stored = await play({});
      const p1 = await play({ yaml: draft });
      const p2 = await play({ yaml: draft, from: 'worth-posting' });
      const p3 = await play({ yaml: draft, stopBefore: 'notify' });
      const p4 = await play({ yaml: draft, continuePlayId: p3.play.playId, override: { node: 'notify', with: { text: `edited ${ctx.seed}` }, why: 'shorter note' } });
      const p5 = await play({ yaml: draft, set: '슬랙 실패' });
      const edgeSeed = ctx.seed * 7 + 1;
      const e1 = await play({ yaml: draft, edges: { count: 12, seed: edgeSeed } });
      const e2 = await play({ yaml: draft, edges: { count: 12, seed: edgeSeed } });
      const table = (r: typeof e1) => JSON.stringify(r.edges?.rows.map(({ playId: _p, ...rest }) => rest));
      const oldDraft = await play({ yaml: draft.replace('channel: team', 'channel: old') });
      const negatives = [
        (await call('POST', WEAVE_PLAY_ROUTES.play(GRAPH), { yaml: draft, from: 'notify', recordedPlayId: oldDraft.play.playId })).status,
        (await call('POST', WEAVE_PLAY_ROUTES.play(GRAPH), { universe: 'test' })).status,
        (await call('POST', WEAVE_PLAY_ROUTES.play(GRAPH), { from: 'no-such-node' })).status,
        (await call('POST', WEAVE_PLAY_ROUTES.play(GRAPH), { edges: { count: 100000, seed: 1 } })).status,
      ];
      const actual = {
        stored: { status: stored.play.status, outputs: stored.play.outputs.length },
        p1: { status: p1.play.status, outputs: p1.play.outputs.map(o => o.kind), cost: p1.play.costUsd, live: p1.play.llmCalls.live },
        p2: { status: p2.play.status, firstNode: enters(p2)[0], upstreamRan: enters(p2).some(n => n === 'fetch' || n === 'summarize') },
        p3: { status: p3.play.status, pausedAt: p3.play.pausedAt, outputs: p3.play.outputs.length },
        p4: { status: p4.play.status, interventions: p4.play.interventions.length, body: p4.play.outputs[0]?.body, samePlay: p4.play.playId === p3.play.playId },
        p5: { status: p5.play.status, lastNode: enters(p5).at(-1) },
        p6: { count: e1.edges?.count, deterministic: table(e1) === table(e2), rate: typeof e1.edges?.rate === 'number' },
        p7: { network, cost: [stored, p1, p2, p3, p4, p5].reduce((s, r) => s + r.play.costUsd, 0), live: [stored, p1, p2, p3, p4, p5].reduce((s, r) => s + r.play.llmCalls.live, 0) },
        storedUnchanged: sha(pinActiveGraph(GRAPH, { root })!.yaml) === storedBefore,
        negatives,
      };
      const expected = {
        stored: { status: 'needs-human', outputs: 0 },
        p1: { status: 'done', outputs: ['message'], cost: 0, live: 0 },
        p2: { status: 'done', firstNode: 'worth-posting', upstreamRan: false },
        p3: { status: 'paused', pausedAt: 'notify', outputs: 0 },
        p4: { status: 'done', interventions: 1, body: `edited ${ctx.seed}`, samePlay: true },
        p5: { status: 'failed', lastNode: 'failed' },
        p6: { count: 12, deterministic: true, rate: true },
        p7: { network: 0, cost: 0, live: 0 },
        storedUnchanged: true,
        negatives: [400, 400, 400, 400],
      };
      ctx.recorder.event('graph.weave-play', { actual, expected, edges: { seed: edgeSeed, passed: e1.edges?.passed, count: e1.edges?.count } });
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'weave play scene mismatch', diff: JSON.stringify({ actual, expected }) };
    } finally {
      globalThis.fetch = realFetch;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
