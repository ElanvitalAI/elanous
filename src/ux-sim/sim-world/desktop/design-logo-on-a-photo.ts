// DESIGN-LOGO-ON-A-PHOTO — a photo and a logo come in, one corner is pulled, size, strength and «like print» are set: the board opened again, its PNG, its
// SVG and the sheet of all screens show one and the same picture, and what stands above the logo covers it.
import { laidOf } from '../../../design/embeds/laid.js';
import type { SimWorldScenario } from '../types.js';
import { fail, fourFields, greyPhoto, near, openDesk } from './design-logo-on-a-photo-desk.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-LOGO-ON-A-PHOTO',
  title: 'Design: a logo lies on a photo of a real thing, and every picture of the board shows the same',
  async run(ctx) {
    const d = await openDesk(ctx.universeRoot, ctx.seed, 'logo-on-photo');
    try {
      await d.open();
      const came = await d.photoAndLogo(await greyPhoto(), await fourFields());
      if (came) return fail(came);
      const before = d.logo()!, frame = d.kept().frames[0]!.id;
      await d.pull(1, 50, 20);
      if (!await d.until(() => d.ready() && d.logo()!.at!.w !== before.at!.w)) return fail('the pulled corner was not kept with a finished picture');
      await d.press([...d.el('lay-fit')!.querySelectorAll('button')].at(-1)); // the whole surface
      if (!await d.until(() => d.ready() && laidOf(d.logo()!)!.fit === 'fill')) return fail('the logo does not take the whole surface');
      await d.press([...d.el('lay-print')!.querySelectorAll('button')].at(-1)); // like print
      if (!await d.until(() => d.ready() && laidOf(d.logo()!)!.printed)) return fail('«like print» was not kept');
      await d.slide('strength', '80');
      if (!await d.until(() => d.logo()!.style?.opacity === 0.8)) return fail('the strength was not kept');

      // A plate above the logo, over its lower right field.
      const at = d.logo()!.at!, plate = await d.post({ action: 'canvas-ops', ops: [{ op: 'add-layer', frame, layer: { id: 'plate', kind: 'container', at: { x: at.x + 30, y: at.y + 60, w: 30, h: 14 }, style: { fill: '#ffffff' } } }] });
      if (plate.status !== 200) return fail(`the plate was refused: ${plate.body.why}`);
      await d.again();
      const shown = d.host.querySelector(`[data-el="design.studio.frame"] g[data-layer-id="${d.logo()!.id}"] image`);
      if (shown?.getAttribute('href') !== d.logo()!.imageSrc) return fail('the page does not show the picture the board keeps');

      const one = await d.files(frame), sheet = await d.files();
      // Multiplied with grey 128 at 80 in 100: a full colour stays 128, an empty one falls to 26.
      const spots = [['red', at.x + 15, at.y + 20, [128, 26, 26]], ['green', at.x + 100, at.y + 30, [26, 128, 26]], ['blue', at.x + 12, at.y + 70, [26, 26, 128]], ['the plate above', at.x + 45, at.y + 67, [255, 255, 255]], ['the photo beside it', at.x + at.w - 6, at.y + at.h - 6, [128, 128, 128]]] as const;
      for (const [what, x, y, is] of spots) {
        if (!near(one.png.at(x, y), is, 8)) return fail(`PNG: ${what} at ${x},${y} is ${one.png.at(x, y).join(' ')}`);
        if (!near(one.svg.at(x, y), one.png.at(x, y), 3)) return fail(`SVG and PNG differ at ${what}`);
      }
      if (!one.svgText.includes(d.logo()!.imageSrc!)) return fail('the SVG does not hold the picture the page shows');
      if (!sheet.svgText.includes(d.logo()!.imageSrc!)) return fail('the sheet of all screens has no logo');
      let red = 0;
      for (let y = 0; y < sheet.png.h; y += 1) for (let x = 0; x < sheet.png.w; x += 1) if (near(sheet.png.at(x, y), [128, 26, 26], 8)) red += 1;
      if (red < 500) return fail(`the PNG of the sheet shows ${red} points of the logo`); // not-policy: a quarter of the logo is over a thousand
      ctx.recorder.event('design.logo-on-a-photo', { seed: ctx.seed, red });
      return { ok: true as const };
    } finally { await d.close(); }
  },
}];
