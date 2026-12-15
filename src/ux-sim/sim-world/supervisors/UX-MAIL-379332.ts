import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldScenarios as desktopScenarios } from '../desktop/browser-ask-about-selection.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UX-MAIL-379332',
  title: 'Mail 379332: registered desktop selection scene executes',
  async run(ctx) {
    const pack = readFileSync(resolve(import.meta.dir, '../../worlds/packs/desktop/browser-ask-about-selection.yaml'), 'utf8');
    const scene = desktopScenarios.find(s => s.id === 'BROWSER-ASK-ABOUT-SELECTION');
    if (!scene || !pack.includes('id: BROWSER-ASK-ABOUT-SELECTION') || !pack.includes('module: src/ux-sim/sim-world/desktop/browser-ask-about-selection.ts')) {
      return { ok: false, diff: 'desktop selection scene is not registered' };
    }
    ctx.recorder.event('supervisors.mail-boundary', { message: 379332, scene: 'desktop/BROWSER-ASK-ABOUT-SELECTION' });
    return scene.run(ctx);
  },
}];
