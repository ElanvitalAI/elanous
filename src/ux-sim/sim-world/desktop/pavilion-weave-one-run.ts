import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateTour, tourExportList } from '../../../../apps/desktop/src/booth-studio/tour-video.js';
import { runPavilionWeave } from '../../../../apps/desktop/src/booth-studio/weave-run-view.js';
import { applyConcept, createConcepts, type Brief, type ConceptCard, type ConceptPlan } from '../../../../apps/desktop/src/booth-studio/concept-3up.js';
import { boothStudioPolicy, initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { initialPropState } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { weaveWindowLifecycle } from '../../../../apps/desktop/src/booth-studio/weave-window-lifecycle.js';
import { studioResultPath, writeStudioJson } from '../../../kit/studio-mcp/app-bridge.js';
import { runStudioWeave } from '../../../kit/studio-mcp/weave-run.js';
import type { SimWorldScenario } from '../types.js';

// The application bridge is a fixture: this checks the shipped graph, command
// schemas and runner, but does not claim a rendered window or real artwork.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAVILION-WEAVE-ONE-RUN',
  title: 'The free Pavilion weave runs and resumes using three pictures for the tour',
  async run(ctx) {
    const root = await mkdtemp(join(tmpdir(), 'pavilion-weave-scene-'));
    const executable = join(root, 'app');
    await writeFile(executable, '', { mode: 0o700 });
    const yaml = await readFile(new URL('../../../../graphs/atelier-pavilion/one-run.yaml', import.meta.url), 'utf8');
    const input = { asset: 'shelf:reception-counter', panel_text: 'Spring', panel: 'back',
      promo: { event: 'Spring', dates: 'January', place: 'Hall', booth_no: 'A1', line: 'Visit us' } };
    const calls: Array<{ id: string; args: Record<string, unknown> }> = [];
    const ctxFor = (signal: AbortSignal) => ({ cwd: root, signal, locale: 'en' as const,
      runner: { async run(): Promise<never> { throw Error('The free weave must not use an engine'); } },
      appBridge: { home: root, platform: 'linux' as const, ownerExecutable: executable, async launch(_path: string, argv: string[]) {
        const request = JSON.parse(await readFile(argv[1]!, 'utf8'));
        calls.push({ id: request.id, args: request.args });
        const result = request.id === 'booth.place' ? { id: 'shelf', wall: 'center', size_m: [1, 1, 1], position_m: [0, 0, 0] }
          : request.id === 'panel.generate' ? { panel_id: 'back', png_path: 'panel.png' }
            : request.id === 'booth.render' ? { png_path: `${request.args.view}.png` } : { ready: true };
        await writeStudioJson(studioResultPath(argv[1]!), result);
      } },
    });
    try {
      const first = await runStudioWeave({ yaml, input, root, ctxFor });
      assert.equal(first.status, 'done');
      assert.equal(first.cards.shelf?.result?.asset, input.asset);
      assert.deepEqual(calls.map(call => call.id), ['booth.place', 'panel.generate', 'booth.render', 'booth.render', 'booth.render', 'promo.make']);
      assert.deepEqual(calls.filter(call => call.id === 'booth.render').map(call => call.args.view), ['corner', 'front', 'top']);
      assert.equal(calls.find(call => call.id === 'panel.generate')?.args.background, 'gradient');
      const renders = ['corner', 'front', 'top'].map(view => ({ view: view as 'corner' | 'front' | 'top', name: `${view}.png`, data: new Blob(['sample'], { type: 'image/png' }) }));
      assert.equal((await generateTour({ renders, requested: 0, resolve: async () => undefined })).status, 'fallback');
      assert.deepEqual(tourExportList({ renders }).flatMap(group => group.files.map(file => file.name)), ['corner.png', 'front.png', 'top.png']);
      calls.length = 0;
      const again = await runStudioWeave({ yaml, input: { ...input, panel_text: 'Summer' }, root, ctxFor, from: 'panel', previous: first.cards });
      assert.equal(again.status, 'done');
      assert.deepEqual(calls.map(call => call.id), ['panel.generate', 'booth.render', 'booth.render', 'booth.render', 'promo.make']);
      assert.equal(calls[0]?.args.text, 'Summer');
      calls.length = 0;
      const stop = new AbortController();
      const stopped = await runStudioWeave({ yaml, input, root, ctxFor, signal: stop.signal,
        onCard(id, card) { if (id === 'panel' && card.state === 'done') stop.abort(); } });
      assert.equal(stopped.cards.panel?.state, 'done');
      assert.deepEqual(calls.map(call => call.id), ['booth.place', 'panel.generate']);
      calls.length = 0;
      const resumed = await runStudioWeave({ yaml, input, root, ctxFor, from: 'corner', previous: stopped.cards });
      assert.equal(resumed.status, 'done');
      assert.deepEqual(calls.map(call => call.id), ['booth.render', 'booth.render', 'booth.render', 'promo.make']);
      const bad = await runStudioWeave({ yaml, input: { ...input, asset: 'shelf:missing' }, root, ctxFor });
      assert.equal(bad.cards.shelf?.state, 'failed');
      const policy = boothStudioPolicy();
      let booth = { studio: initialStudioState(policy), props: initialPropState() };
      let candidates: ConceptCard[] = [];
      let chosen = '';
      const saved: string[] = [];
      const bytes = await readFile(new URL('../../../../apps/desktop/src/booth-studio/fixtures/golden-v1/01-reception-counter.jpg', import.meta.url));
      const photo = new File([bytes], '01-reception-counter.jpg', { type: 'image/jpeg' });
      const windowRun = await runPavilionWeave({ brief: 'Bright spring fair', ...input.promo, photo }, {
        policy, state: () => booth.studio, wake() {},
        async concept(request) {
          if (request.id === 'concept.propose') {
            const brief = request.args.brief as Brief;
            const plans = request.args.plans as ConceptPlan[];
            const result = await createConcepts(brief, { planConcepts: async () => plans }, brief, booth.studio.dims);
            candidates = result.cards;
            return { ids: candidates.map(card => card.id) };
          }
          chosen = String(request.args.id);
          const card = candidates.find(value => value.id === chosen)!;
          booth = applyConcept(booth, card, {
            back: { id: 'back-art', name: 'back.png', widthPx: 1, heightPx: 1 },
            fascia: { id: 'fascia-art', name: 'fascia.png', widthPx: 1, heightPx: 1 },
          }, chosen).current;
          return { id: chosen };
        },
        async renderPng() { return new Blob(['fixture'], { type: 'image/png' }); },
        async attachPhoto(file) {
          assert.equal(file, photo);
          booth.studio = studioReducer(booth.studio, { type: 'add-asset', asset: { id: 'photo-art', name: file.name, widthPx: 1, heightPx: 1 } }, policy);
          booth.studio = studioReducer(booth.studio, { type: 'assign', panelId: 'back', assetId: 'photo-art' }, policy);
          return booth.studio.panels.back.assetId === 'photo-art';
        },
        async saveAll(files) { saved.push(...files.map(file => file.name)); return { saved: files.length, asked: files.length }; },
        async promo() { return true; },
      });
      assert.ok('ready' in windowRun && windowRun.ready);
      assert.equal(candidates.length, 3);
      assert.ok(chosen);
      assert.equal(booth.studio.panels.back.assetId, 'photo-art');
      assert.equal(saved.length, 3);
      let hidden = false; let prevented = false;
      const lifecycle = weaveWindowLifecycle(() => { hidden = true; });
      lifecycle.observe('weave started');
      lifecycle.close({ preventDefault() { prevented = true; } });
      assert.ok(hidden && prevented);
      lifecycle.observe('weave completed');
      prevented = false;
      lifecycle.close({ preventDefault() { prevented = true; } });
      assert.equal(prevented, false);
      ctx.recorder.event('pavilion.weave.free-path', { views: renders.length, concepts: candidates.length, panelRerun: true, resumed: true, invalidShelfRefused: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'free-weave', diff: error instanceof Error ? error.message : String(error) };
    }
  },
}];
