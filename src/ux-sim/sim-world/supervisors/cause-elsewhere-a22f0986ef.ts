// Partial proof: parsing an explicitly supplied window does not itself enable live firing.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadWeavePlayPolicy, WEAVE_PLAY_POLICY_FILE } from '../../../graph-v2/play/policy.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { generateEdgeScenarios } from '../../../graph-v2/play/edges.js';
import { cardAsk, checkCronFirstFire } from '../../../loops/cron-first-fire-gate.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES } from '../../../nexus/api/weave-play-wire.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-A22F0986EF',
  title: 'A declared window is read without changing edge policy',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'weave-play.yaml');
    const base = readFileSync(WEAVE_PLAY_POLICY_FILE, 'utf8');
    writeFileSync(file, `${base}\nlive:\n  first_firing_window:\n    start: '2026-12-30T00:00:00.000Z'\n    end: '2026-12-30T01:00:00.000Z'\n`);
    const policy = loadWeavePlayPolicy(file);
    assert.deepEqual(policy.liveFirstFiringWindow, { start: '2026-12-30T00:00:00.000Z', end: '2026-12-30T01:00:00.000Z' });
    // source: graphs/policies/weave-play.yaml — pin the pre-existing consumer-facing fields independently.
    assert.deepEqual({ universes: policy.universes, sim: policy.sim, edges: policy.edges }, {
      universes: ['sim'],
      sim: {
        defaultSet: '기본', defaultSeed: 1, defaultClock: '2026-01-01T00:00:00.000Z', stepMs: 1000, nodeTimeoutMs: 30000,
        outsideSendContracts: ['notify.channel@1', 'app-publish.action@1', 'store.write@1', 'hand.handoff@1'],
        boundaryContracts: ['extract.item@1', 'notify.channel@1', 'app-publish.action@1', 'store.read@1', 'store.write@1', 'market-data.quote@1', 'hand.turn@1', 'hand.handoff@1'],
        outputBodyMax: 4000, graphCacheMax: 32,
        webSizes: [{ id: 'phone', widthPx: 390, heightPx: 844 }, { id: 'tablet', widthPx: 768, heightPx: 1024 }, { id: 'desktop', widthPx: 1280, heightPx: 800 }],
      },
      edges: { defaultCount: 12, maxCount: 64, ledgerCount: 5, axes: ['node-fail', 'node-timeout', 'flaky-boundary', 'empty-trigger', 'clock-skew'], flakyFailFirst: 2, clockSkewMs: 86400000, timeoutOvershootMs: 1000 },
    });
    const unchangedPolicy = loadWeavePlayPolicy();
    assert.deepEqual({ universes: policy.universes, sim: policy.sim, edges: policy.edges }, { universes: unchangedPolicy.universes, sim: unchangedPolicy.sim, edges: unchangedPolicy.edges });
    const yaml = readFileSync(resolve(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8');
    const set = { name: '기본' };
    // source: graphs/policies/weave-play.yaml edges.max_count and sim.default_seed.
    assert.equal(generateEdgeScenarios(yaml, set, { count: 64, seed: 1, policy }).length, 64);
    assert.throws(() => generateEdgeScenarios(yaml, set, { count: 65, seed: 1, policy }), /edge-count-over-cap/);
    assert.deepEqual(generateEdgeScenarios(yaml, set, { count: 12, seed: 1, policy }), generateEdgeScenarios(yaml, set, { count: 12, seed: 1, policy: unchangedPolicy }));
    const request = new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ yaml }) });
    const response = await handleWeavePlay('POST', WEAVE_PLAY_ROUTES.play('weave-play-demo'), request, { root: ctx.universeRoot, policy });
    assert.equal(response.status, 200);
    const body = await response.json() as { play: { playId: string; status: string; outputs: unknown; costUsd: number }; liveFirstFiringWindow?: unknown };
    const baselineResponse = await handleWeavePlay('POST', WEAVE_PLAY_ROUTES.play('weave-play-demo'), new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ yaml }) }), { root: ctx.universeRoot, policy: unchangedPolicy });
    assert.equal(baselineResponse.status, 200);
    const baselineBody = await baselineResponse.json() as { play: { status: string; outputs: unknown; costUsd: number } };
    assert.deepEqual({ status: body.play.status, outputs: body.play.outputs, costUsd: body.play.costUsd }, { status: baselineBody.play.status, outputs: baselineBody.play.outputs, costUsd: baselineBody.play.costUsd });
    assert.deepEqual(body.liveFirstFiringWindow, { start: '2026-12-30T00:00:00.000Z', end: '2026-12-30T01:00:00.000Z' });
    const past = await handleWeavePlay('GET', `${WEAVE_PLAY_ROUTES.play('weave-play-demo')}/${body.play.playId}`, new Request('http://localhost/'), { root: ctx.universeRoot, policy });
    assert.equal(past.status, 200);
    const pastBody = await past.json() as { liveFirstFiringWindow?: unknown };
    assert.deepEqual(pastBody.liveFirstFiringWindow, { start: '2026-12-30T00:00:00.000Z', end: '2026-12-30T01:00:00.000Z' });
    const edgesRequest = new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ yaml, edges: { count: 1, seed: 7 } }) });
    const withEdges = await handleWeavePlay('POST', WEAVE_PLAY_ROUTES.play('weave-play-demo'), edgesRequest, { root: ctx.universeRoot, policy });
    assert.equal(withEdges.status, 200);
    // source: graphs/policies/weave-play.yaml edges.max_count.
    const overCap = await handleWeavePlay('POST', WEAVE_PLAY_ROUTES.play('weave-play-demo'), new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ yaml, edges: { count: 65, seed: 1 } }) }), { root: ctx.universeRoot, policy });
    assert.equal(overCap.status, 400);
    assert.equal((await overCap.json() as { error: string }).error, 'edge-count-over-cap: count must be 1..64 and seed ≥ 0');
    const edgesBody = await withEdges.json() as { liveFirstFiringWindow?: unknown };
    assert.deepEqual(edgesBody.liveFirstFiringWindow, { start: '2026-12-30T00:00:00.000Z', end: '2026-12-30T01:00:00.000Z' });
    assert.throws(() => loadWeavePlayPolicy(join(ctx.universeRoot, 'missing.yaml')));
    // Copy the actual module into the isolated universe so its default path resolves there, not to the shared checkout.
    const modulePath = join(ctx.universeRoot, 'src/graph-v2/play/policy.ts');
    const defaultFile = join(ctx.universeRoot, 'graphs/policies/weave-play.yaml');
    mkdirSync(dirname(modulePath), { recursive: true });
    mkdirSync(dirname(defaultFile), { recursive: true });
    copyFileSync(resolve(import.meta.dir, '../../../graph-v2/play/policy.ts'), modulePath);
    symlinkSync(resolve(import.meta.dir, '../../../../node_modules'), join(ctx.universeRoot, 'node_modules'), 'dir');
    writeFileSync(defaultFile, base);
    const isolated = await import(modulePath);
    assert.equal(isolated.loadWeavePlayPolicy().liveFirstFiringWindow, null);
    const absent = await handleWeavePlay('GET', `${WEAVE_PLAY_ROUTES.play('weave-play-demo')}/${body.play.playId}`, new Request('http://localhost/'), { root: ctx.universeRoot, policy: isolated.loadWeavePlayPolicy() });
    assert.equal(absent.status, 200);
    assert.equal((await absent.json() as { liveFirstFiringWindow?: unknown }).liveFirstFiringWindow, null);
    const changed = parse(base);
    changed.live = { first_firing_window: { start: '2026-12-31T00:00:00.000Z', end: '2026-12-31T01:00:00.000Z' } };
    writeFileSync(defaultFile, stringify(changed));
    assert.deepEqual(isolated.loadWeavePlayPolicy().liveFirstFiringWindow, { start: '2026-12-31T00:00:00.000Z', end: '2026-12-31T01:00:00.000Z' });
    writeFileSync(defaultFile, 'version: [');
    assert.throws(() => isolated.loadWeavePlayPolicy());
    writeFileSync(defaultFile, base);
    assert.equal(isolated.loadWeavePlayPolicy().liveFirstFiringWindow, null);
    // The existing Play entry must not turn the declaration into permission to run live.
    const play = await playWeave({ root: ctx.universeRoot, yaml: '', universe: 'live', policy });
    assert.deepEqual(play, { ok: false, error: 'universe-refused: Play runs only in the sim universe in M0 (asked live)' });
    // Exercise the existing clock door separately: only a human answer releases a write.
    const ledger = new DecisionLedger({ stateDir: ctx.universeRoot });
    const gateNode = 'clock';
    const gate = { root: ctx.universeRoot, workflowName: 'policy-window-test', nodeId: gateNode, cron: '0 9 * * *',
      definition: { nodes: [{ id: 'write', bash: 'echo test' }] }, ask: cardAsk(ctx.universeRoot, ledger) };
    const held = await checkCronFirstFire(gate);
    assert.equal(held.fire, false);
    const cards = ledger.list({ status: 'all' });
    assert.equal(cards.length, 1);
    ledger.decide(cards[0]!.id, 'a', { kind: 'human' });
    assert.deepEqual(await checkCronFirstFire(gate), { fire: true, reason: 'approved-now' });
    assert.deepEqual(await checkCronFirstFire(gate), { fire: true, reason: 'approved' });
    ctx.recorder.event('policy-window', { window: policy.liveFirstFiringWindow, maxCount: policy.edges.maxCount });
    return { ok: true };
  },
}];
