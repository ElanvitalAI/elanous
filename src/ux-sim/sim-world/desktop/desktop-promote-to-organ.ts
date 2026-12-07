import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESKTOP_PANE_PROMOTION_PATH } from '../../../desktop-overview/pane-promotion.js';
import { listPromotedPaneOrgans, promoteDesktopPanes } from '../../../desktop-overview/pane-organ-store.js';
import { handleDesktopOverview, loadDesktopOverviewPolicy } from '../../../nexus/api/desktop-overview-route.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa, textOf } from './overview-render.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-PROMOTE-TO-ORGAN',
  title: 'Promote three Overview panes with confirmed Elans membership and preserve pane data on failures',
  async run(ctx) {
    const selected = ['split-design', 'split-build', 'split-review'];
    const panes = [...selected, 'split-other'].map((terminalId) => ({
      terminalId, cwd: ctx.universeRoot, alive: true, lastOutputAt: 1, lines: [`output from ${terminalId}`],
    }));
    for (const mode of ['success', 'write-failure', 'read-failure'] as const) {
      const root = join(ctx.universeRoot, mode);
      mkdirSync(root, { recursive: true });
      const dir = join(root, 'organs');
      const policy = workCanvasPolicy();
      const store = createOrganEventStore({ dir, policy, ledger: createArtifactsLedger(join(root, 'artifacts'), policy) });
      let status = 0;
      let readFailed = false;
      const page = await renderPwa('../../../../apps/pwa/src/components/overview/DesktopOverview.tsx', 'DesktopOverview', async (path, method, body) => {
        if (path === '/v1/projects') return { projects: [] };
        if (path === '/v1/sessions/store') return { sessions: [] };
        if (path !== '/v1/desktop/overview' && path !== DESKTOP_PANE_PROMOTION_PATH) return new Error(`Unexpected request: ${path}`);
        if (mode === 'write-failure' && method === 'POST') writeFileSync(dir, 'blocked');
        const response = await handleDesktopOverview(new Request(new URL(path, 'http://device'), {
          method, ...(body ? { body: JSON.stringify(body) } : {}),
        }), {
          authorize: () => true, policy: loadDesktopOverviewPolicy, listPanes: () => panes, now: () => 1,
          paneEvents: () => ({ event: null, children: [] }), listElans: () => [],
          listPromotedOrgans: () => listPromotedPaneOrgans(store),
          promotePanes: (ids) => promoteDesktopPanes(store, ids),
        });
        const result = await response.json();
        if (method === 'POST') {
          status = response.status;
          if (mode === 'write-failure') unlinkSync(dir);
          if (mode === 'read-failure' && response.ok) {
            renameSync(dir, join(root, 'saved-organs'));
            writeFileSync(dir, 'blocked');
          }
        } else readFailed ||= result.elans.ok === false;
        return response.ok ? result : new Error(`HTTP ${response.status}`);
      });
      try {
        const click = async (selector: string) => {
          const control = page.doc.querySelector<HTMLElement>(selector);
          if (!control) throw new Error(`Missing control: ${selector}`);
          await page.act(() => control.click());
        };
        await click('[data-elanous-show-all]');
        const output = () => [...page.doc.querySelectorAll('[data-elanous-overview-tile] pre')].map((pane) => pane.textContent);
        const before = output();
        for (const id of selected) await click(`[data-elanous-select-pane="${id}"]`);
        await click('[data-elanous-promote]');
        await page.settle();
        const after = output();
        const cards = page.doc.querySelectorAll('[aria-label="Elans"] [data-elanous-promoted-organ]');
        const members = [...cards].flatMap((card) => [...card.querySelectorAll('[data-elanous-organ-member]')].map((member) => member.textContent));
        const feedback = textOf(page.doc, '[aria-label="Elans"]');
        const preserved = before.length === panes.length && JSON.stringify(before) === JSON.stringify(after);
        const ok = preserved && (mode === 'success'
          ? status === 201 && cards.length === 1 && members.join() === selected.join() && feedback.includes('Captain · 3 members')
          : cards.length === 0 && (mode === 'write-failure'
            ? status === 500 && listPromotedPaneOrgans(store).length === 0 && feedback.includes('Promotion failed') && page.doc.querySelectorAll('[data-elanous-select-pane]:checked').length === 3
            : status === 201 && readFailed && feedback.includes('Organ membership could not be confirmed')));
        const observed = { mode, status, readFailed, organs: cards.length, members, preserved, feedback };
        ctx.recorder.event('desktop.promotion.check', observed);
        if (!ok) return { ok: false, reason: mode, diff: JSON.stringify(observed) };
      } finally {
        await page.close();
      }
    }
    return { ok: true };
  },
}];
