import { join } from 'node:path';
import { JSDOM, ResourceLoader } from 'jsdom';
import { LivePreview, openLivePreview } from '../../../../apps/desktop/src/design/live-preview.js';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { handlePreviewEvent } from '../desktop/design-live-preview-overlay.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

class OfflineResources extends ResourceLoader {
  requests = 0;

  override fetch(): null {
    this.requests++;
    return null;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-LIVE-PREVIEW-OVERLAY-3',
  title: 'Desktop live preview events pass in the test universe and rejected previews leave the page intact',
  async run(ctx) {
    const pack = resolveSimKitPackRef('desktop/design-live-preview-overlay');
    const expectedScenes = ['DESIGN-LIVE-PREVIEW-EVENT', 'DESIGN-LIVE-PREVIEW-TOGGLE'];
    // The shard holds these two (it may hold more scenes, as DESIGN-LIVE-PREVIEW-UNMATCHED since it was added).
    if (!expectedScenes.every(scene => pack.scenes.includes(scene)) || pack.kind !== 'shard') {
      return { ok: false, diff: `Expected the desktop overlay shard with ${expectedScenes.join(', ')}, got ${pack.kind}: ${pack.scenes.join(', ')}` };
    }
    for (const scene of pack.scenes) {
      // The judge already supplies the network sandbox. Reuse its isolation for the desktop kernel.
      const summary = await runSimWorlds({
        worldId: pack.world, seed: ctx.seed, engine: ctx.engine, only: scene,
        stateRoot: ctx.universeRoot, runId: scene, expectBaseFile: null, isolate: 'inline',
        env: { ELANOUS_CONFIG_DIR: join(ctx.universeRoot, 'config') },
      });
      const verdicts = summary.scenarios.map(row => row.verdict);
      ctx.recorder.event('desktop-preview-scene', { scene, verdicts });
      if (!summary.ok || verdicts.length !== 1 || verdicts[0] !== 'pass') {
        return { ok: false, diff: `${scene}: expected one pass, got ${verdicts.join(', ') || 'no verdict'}` };
      }
    }

    const resources = new OfflineResources();
    const dom = new JSDOM('<p class="target">text</p>', { resources });
    try {
      const doc = dom.window.document;
      const before = doc.documentElement.outerHTML;
      const preview = new LivePreview(doc);
      const request = {
        designLink: { ref: 'preview-project' },
        devServerUrl: 'http://preview.invalid',
        windows: [{ id: 'missing', url: 'http://preview.invalid' }],
        patches: [{ selector: '.target', properties: { color: 'blue' } }],
      };
      const empty = openLivePreview({ ...request, designLink: null }, () => doc);
      const missing = openLivePreview(request, () => undefined);
      let unsafeReason: string | undefined;
      try {
        handlePreviewEvent(preview, {
          type: 'apply',
          patches: [{ selector: '.target', properties: { background: 'url(https://preview.invalid/image.png)' } }],
        });
      } catch (error) {
        unsafeReason = error instanceof Error ? error.message : String(error);
      }
      const observed = [
        empty.status, empty.reason, empty.preview,
        missing.status, missing.reason, missing.preview,
        unsafeReason, preview.state, doc.documentElement.outerHTML === before, resources.requests,
      ];
      const expected = [
        'refused', 'No Design project link', null,
        'refused', 'Dev window document unavailable', null,
        'Unsafe style declaration', 'original', true, 0,
      ];
      ctx.recorder.event('desktop-preview-refusals', { observed });
      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, diff: `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
    } finally {
      dom.window.close();
    }
  },
}];
