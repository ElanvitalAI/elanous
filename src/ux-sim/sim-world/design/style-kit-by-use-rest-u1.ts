import { boardFromPlan } from '../../../design/board-from-prompt.js';
import { styleTokensForUse } from '../../../design/style-kit-by-use.js';
import { applyDesignBrand, defaultBrandKit } from '../../../../apps/desktop/src/booth-studio/brand-kit.js';
import { createCanvas, styleKitInput } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import type { SimWorldScenario } from '../types.js';

const plan = { steps: [{ title: 'Content', elements: [{ kind: 'text' as const, text: 'Only the content' }] }, { title: 'Review', elements: [{ kind: 'text' as const, text: 'Newsletter' }] }, { title: 'Send', elements: [{ kind: 'button' as const, text: 'Send' }] }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STYLE-KIT-BY-USE-REST-U1',
  title: 'Choosing a use applies its shared style kit in Design and Atelier',
  async run(ctx) {
    const design = boardFromPlan(plan, { title: 'newsletter content', device: 'web', now: '2026-12-27T00:00:00Z', use: 'newsletter' });
    const designTokens = design.themeTokens;
    const newsletterExpected = styleTokensForUse('newsletter');
    const designCheck = Object.entries(newsletterExpected).every(([key, value]) => designTokens[key] === value);

    const canvas = createCanvas();
    const atelierSelected = styleKitInput(canvas, 'thumbnail');
    const atelierExpected = styleTokensForUse('thumbnail');
    const atelierCheck = atelierSelected && canvas.styleKitUse === 'thumbnail'
      && JSON.stringify(canvas.styleTokens) === JSON.stringify(atelierExpected);

    const brand = applyDesignBrand(defaultBrandKit(), 'content.png', atelierExpected);
    const sharedKitCheck = brand.primary === atelierExpected['--accent'] && brand.secondary === atelierExpected['--bg'];
    ctx.recorder.event('style-kit-by-use', { design: designCheck, atelier: atelierCheck, shared: sharedKitCheck });
    if (!designCheck) return { ok: false, diff: 'Design newsletter selection did not apply its complete kit' };
    if (!atelierCheck) return { ok: false, diff: 'Atelier thumbnail selection did not apply its complete kit' };
    if (!sharedKitCheck) return { ok: false, diff: 'Atelier did not consume the selected shared kit' };
    return { ok: true };
  },
}];
