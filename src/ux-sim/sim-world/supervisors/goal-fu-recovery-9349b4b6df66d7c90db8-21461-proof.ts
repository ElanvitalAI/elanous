import { NOT_ASKED } from '../../../acp/tool-reach.js';
import { requiresAcpToolApproval } from '../../../acp/tool-approval.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { _resetWebSearchProvidersForTests, addWebSearchProviderFirst } from '../../../web-search/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-9349B4B6DF66D7C90DB8-21461-PROOF',
  title: 'PlacesNear classification and readonly catalogue',
  async run(ctx) {
    if (NOT_ASKED.PlacesNear !== 'reads nearby places' || requiresAcpToolApproval('PlacesNear') !== false) {
      return { ok: false, diff: 'PlacesNear unasked read classification missing' };
    }
    const surface = toolSurface('readonly');
    if (JSON.stringify(surface.specs.map((spec) => spec.name)) !== JSON.stringify([
      'Read', 'Grep', 'WebSearch', 'Plan', 'MarkStepDone', 'NotesSearch', 'NotesRead', 'PlacesNear',
    ])) {
      return { ok: false, diff: 'readonly catalogue does not include PlacesNear in the expected order' };
    }
    let seen = '';
    _resetWebSearchProvidersForTests(false);
    addWebSearchProviderFirst({
      id: 'exa', displayName: 'Fake Exa', available: () => true,
      async search(query) {
        seen = query.query;
        return { providerName: 'Fake Exa', durationMs: 0, hits: [{ url: 'https://example.test/store', title: 'Local Store', snippet: 'A nearby store' }] };
      },
    });
    try {
      const result = await surface.dispatch('PlacesNear', { query: 'store', near: 'Station' }, {
        cwd: ctx.universeRoot, signal: new AbortController().signal,
      }) as { numPlaces: number; places: Array<{ name: string }> };
      if (seen !== 'store near Station' || result.numPlaces !== 1 || result.places[0]?.name !== 'Local Store') {
        return { ok: false, diff: 'readonly PlacesNear dispatch did not return the fake provider result' };
      }
    } finally {
      _resetWebSearchProvidersForTests(true);
    }
    return { ok: true };
  },
}];
