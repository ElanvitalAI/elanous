import { DESKTOP_PANE_PROMOTION_PATH } from '../../../desktop-overview/pane-promotion.js';
import { handleDesktopOverview, loadDesktopOverviewPolicy } from '../../../nexus/api/desktop-overview-route.js';
import { simWorldScenarios as desktopScenarios } from '../desktop/desktop-promote-to-organ.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...desktopScenarios[0]!,
  id: 'DESKTOP-PROMOTE-TO-ORGAN-SUPERVISORS',
  async run(ctx) {
    const result = await desktopScenarios[0]!.run(ctx);
    if (!result.ok) return result;
    const response = await handleDesktopOverview(new Request(`http://sim${DESKTOP_PANE_PROMOTION_PATH}`, {
      method: 'POST', body: JSON.stringify({ terminalIds: ['split-missing'] }),
    }), { authorize: () => true, policy: loadDesktopOverviewPolicy, listPanes: () => [], paneEvents: () => ({ event: null, children: [] }) });
    const body = await response.json() as { error?: string };
    ctx.recorder.event('desktop.promotion.edge', { status: response.status, error: body.error });
    if (response.status !== 404 || body.error !== 'pane-not-found') {
      return { ok: false, reason: 'unknown pane response changed', diff: JSON.stringify({ status: response.status, body }) };
    }
    return { ok: true };
  },
}];
