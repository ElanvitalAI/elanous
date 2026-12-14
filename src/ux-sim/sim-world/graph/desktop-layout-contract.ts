import { layoutContract, resolveModeLayout } from '../../../../apps/desktop/src/panels-layout.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-LAYOUT-CONTRACT',
  title: 'Each desktop mode (chat · terminal · browser-full · design) loads its layout contract from the policy',
  async run(ctx) {
    const contract = layoutContract();
    const got = {
      modes: contract.modes,
      focus: contract.modes.map((mode) => resolveModeLayout(contract, mode).layout.focus),
      browserFullSidebar: resolveModeLayout(contract, 'browser-full').layout.sidebar,
      designRight: resolveModeLayout(contract, 'design').layout.right,
      unknown: resolveModeLayout(contract, 'kanban'),
      empty: resolveModeLayout(contract, '').mode,
    };
    ctx.recorder.event('desktop.layout-contract', { synthetic: true, modes: got.modes, focus: got.focus, fallback: got.unknown.reason });
    const want = {
      modes: ['chat', 'terminal', 'browser-full', 'design'],
      focus: ['chat', 'terminal', 'browser', 'canvas'],
      browserFullSidebar: false,
      designRight: 'files',
      unknownMode: 'chat',
      unknownFallback: true,
      empty: 'chat',
    };
    const seen = {
      modes: [...got.modes],
      focus: got.focus,
      browserFullSidebar: got.browserFullSidebar,
      designRight: got.designRight,
      unknownMode: got.unknown.mode,
      unknownFallback: got.unknown.fallback,
      empty: got.empty,
    };
    if (JSON.stringify(seen) !== JSON.stringify(want)) {
      return { ok: false, reason: 'layout contract differs from the declared modes', diff: JSON.stringify({ want, seen }) };
    }
    return { ok: true };
  },
}];
