import { handleDesktopElanSim } from '../../../nexus/api/desktop-elan-sim.js';
import { renderPwa, textOf } from '../desktop/overview-render.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-DESKTOP-TAB', title: 'Desktop Elan simulation receipt',
  async run(ctx) {
    const client = { fetchJson: async (path: string, init?: RequestInit) => {
      const response = await handleDesktopElanSim(new Request(new URL(path, 'http://device'), init), () => true, ctx.universeRoot);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    } };
    const page = await renderPwa('../../../../apps/pwa/src/components/workflows/ElanSim.tsx', 'ElanSim', () => { throw new Error('unexpected request'); }, { agent: 'brd', client });
    try {
      if (!textOf(page.doc, '[data-el="elan.sim.empty"]').includes('Try it')) return simWorldFailure('empty missing', 'Expected empty receipt state');
      const button = page.doc.querySelector<HTMLButtonElement>('[data-el="elan.sim.run"]');
      if (!button || button.disabled) return simWorldFailure('run missing', 'Expected a selectable scene');
      await page.act(() => button.click());
      await page.settle();
      if (!page.doc.querySelector('[data-el="elan.sim.receipt"]')) return simWorldFailure(page.doc.body.textContent ?? '', 'Expected receipt');
      if (page.doc.querySelectorAll('[data-el="elan.sim.tick"]').length !== 1) return simWorldFailure(page.doc.body.textContent ?? '', 'Expected one tick');
      if (!textOf(page.doc, '[data-el="elan.sim.expect"]').includes('Pass')) return simWorldFailure(page.doc.body.textContent ?? '', 'Expected passing behavior row');
      return { ok: true };
    } finally { await page.close(); }
  },
}];
