import { join } from 'node:path';
import { listPromotedPaneOrgans, promoteDesktopPanes } from '../../../desktop-overview/pane-organ-store.js';
import { handleDesktopOverview, loadDesktopOverviewPolicy } from '../../../nexus/api/desktop-overview-route.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { renderPwa } from '../desktop/overview-render.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORGAN-PROMOTED-LIST-PAGINATE',
  title: 'Overview lists every promoted pane organ beyond listMax',
  async run(ctx) {
    const policy = workCanvasPolicy();
    const open = () => createOrganEventStore({
      dir: join(ctx.universeRoot, 'organs'), policy,
      ledger: createArtifactsLedger(join(ctx.universeRoot, 'artifacts'), policy),
    });
    const writer = open();
    const expected = new Map<string, string[]>();
    for (let i = 0; i < policy.store.listMax + 3; i++) {
      const members = [`design-${i}`, `build-${i}`, `review-${i}`];
      const { id } = promoteDesktopPanes(writer, [...members]);
      expected.set(id, members);
    }
    const reader = open();
    const capped = reader.list().length;
    if (expected.size !== policy.store.listMax + 3 || capped !== policy.store.listMax) {
      return { ok: false, reason: 'Promotion IDs collided or ordinary list cap changed', diff: JSON.stringify({ capped, count: expected.size }) };
    }
    const page = await renderPwa('../../../../apps/pwa/src/components/overview/DesktopOverview.tsx', 'DesktopOverview', async (path) => {
      if (path === '/v1/projects') return { projects: [] };
      if (path === '/v1/sessions/store') return { sessions: [] };
      if (path !== '/v1/desktop/overview') throw new Error(`Unexpected request: ${path}`);
      const response = await handleDesktopOverview(new Request(new URL(path, 'http://device')), {
        authorize: () => true, policy: loadDesktopOverviewPolicy, listPanes: () => [], listElans: () => [],
        paneEvents: () => ({ event: null, children: [] }), listPromotedOrgans: () => listPromotedPaneOrgans(reader),
      });
      return response.json();
    });
    try {
      const cards = page.doc.querySelectorAll('[aria-label="Elans"] [data-elanous-promoted-organ]');
      for (const card of cards) {
        const id = card.getAttribute('data-elanous-promoted-organ')!;
        const members = [...card.querySelectorAll('[data-elanous-organ-member]')].map((node) => node.textContent);
        if (JSON.stringify(members) !== JSON.stringify(expected.get(id))) {
          return { ok: false, reason: 'Unexpected organ or membership', diff: JSON.stringify({ id, members, expected: expected.get(id) }) };
        }
        expected.delete(id);
      }
      ctx.recorder.event('overview.promoted', { capped, rendered: cards.length, missing: [...expected.keys()] });
      if (expected.size) return { ok: false, reason: 'Missing promoted organs', diff: JSON.stringify([...expected.keys()]) };
      return { ok: true };
    } finally {
      await page.close();
    }
  },
}];
