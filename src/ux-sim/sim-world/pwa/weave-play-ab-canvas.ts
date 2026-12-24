// Drive the canvas through the real Play/compare/assumptions API in the isolated universe.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES, type PlayAbRequest, type PlayAbResponse, type PlayAssumptionsDoc, type PlayRequest, type PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-AB-CANVAS', title: 'A/B receipts apply and lock',
  async run(ctx) {
    const yaml = readFileSync(join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8')
      .replace('ok: approve-post, fail: done', 'ok: done, fail: done');
    const graph = 'weave-play-demo';
    const trigger = { url: 'https://example.test/post/1', text: 'example' };
    const good = { name: 'good', llm: 'stub' as const, trigger };
    const bad = { name: 'bad', llm: 'stub' as const, trigger, stubs: { fetch: { ok: false, outcome: 'fail' } } };
    const path = '../../../../apps/pwa/src/components/editor/weave-play-ab-proof.tsx';
    const { proveReceiptCanvas } = await import(new URL(path, import.meta.url).href) as {
      proveReceiptCanvas(yaml: string, doc: PlayAssumptionsDoc, ports: {
        play(request: PlayRequest): Promise<PlayResponse>; compare(request: PlayAbRequest): Promise<PlayAbResponse>;
        save(doc: PlayAssumptionsDoc): Promise<{ ok: true }>;
      }): Promise<{ disabled: boolean; reason: string; verdict: string; axes: string[]; failures: string }>;
    };
    const call = async (method: string, route: string, data?: unknown) => {
      const req = new Request('http://daemon.test/', { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
      const response = await handleWeavePlay(method, route, req, { root: ctx.universeRoot });
      const json = await response.json();
      if (!response.ok) throw new Error(`API ${response.status}: ${JSON.stringify(json)}`);
      return json;
    };
    let saves = 0;
    const ports = {
      play: async (request: PlayRequest) => await call('POST', WEAVE_PLAY_ROUTES.play(graph), request) as PlayResponse,
      compare: async (request: PlayAbRequest) => await call('POST', WEAVE_PLAY_ROUTES.compareAb(graph), request) as PlayAbResponse,
      save: async (doc: PlayAssumptionsDoc) => { const result = await call('PUT', WEAVE_PLAY_ROUTES.assumptions(graph), doc); saves++; return result as { ok: true }; },
    };
    const doc = (a: typeof good, b: typeof good): PlayAssumptionsDoc => ({ apiVersion: 'elanous.dev/simkit-assumptions/v1', graph, default: a.name, sets: [a, b] });
    const better = await proveReceiptCanvas(yaml, doc(bad, good), ports);
    const stored = await call('GET', WEAVE_PLAY_ROUTES.assumptions(graph)) as PlayAssumptionsDoc;
    const savesAfterBetter = saves;
    const regressed = await proveReceiptCanvas(yaml, doc(good, bad), ports);
    const afterLock = await call('GET', WEAVE_PLAY_ROUTES.assumptions(graph)) as PlayAssumptionsDoc;
    ctx.recorder.event('weave-play-ab-canvas', { better, regressed, saves, storedDefault: stored.default });
    if (better.disabled || !better.verdict.includes('b-better') || stored.default !== 'good' || savesAfterBetter !== 1)
      return simWorldFailure('Better B must be applied once as the stored default');
    if (!regressed.disabled || !regressed.verdict.includes('b-regressed') || !regressed.reason.includes('B regressed') || saves !== 1 || afterLock.default !== 'good')
      return simWorldFailure('Regressed B must be locked with a reason');
    if ([better, regressed].some(result => result.axes.length !== 2 || result.axes.some(axis => !axis.includes('runs') || !axis.includes('m.timeMs') || !axis.includes('m.costUsd'))))
      return simWorldFailure('Both sides must display canonical measured axes');
    if (!regressed.failures.includes('play@1')) return simWorldFailure('The new failure must appear on the comparison');
    return { ok: true };
  },
}];
