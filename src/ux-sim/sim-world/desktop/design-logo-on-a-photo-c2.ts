// DESIGN-LOGO-ON-A-PHOTO-C2 — the saved picture is made from the original file: every field of it stands between its corners, a mark keeps its proportions
// on the surface, the strength counts once in every file, and flat again is the file that came in.
import { laidOf, originalOf } from '../../../design/embeds/laid.js';
import type { SimWorldScenario } from '../types.js';
import { fail, fourFields, greyPhoto, near, openDesk, shot } from './design-logo-on-a-photo-desk.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-LOGO-ON-A-PHOTO-C2',
  title: 'Design: the saved picture shows the original logo between its four corners, in its own proportions',
  async run(ctx) {
    const d = await openDesk(ctx.universeRoot, ctx.seed, 'logo-on-photo-c2');
    try {
      await d.open();
      const came = await d.photoAndLogo(await greyPhoto(), await fourFields());
      if (came) return fail(came);
      const frame = d.kept().frames[0]!.id, id = d.logo()!.id, file = await shot(Buffer.from(originalOf(d.logo()!.imageData!).split(',')[1]!, 'base64'));
      if (file.w !== 80 || !near(file.at(10, 10), [255, 0, 0, 255], 0)) return fail('the original is not the file that came in'); // the size of the made-up logo
      const lay = async (more: Record<string, unknown>): Promise<string | null> => { const said = await d.post({ action: 'canvas-ops', ops: [{ op: 'lay-on', frame, layer: id, ...more }] }); return said.status === 200 && d.ready() ? null : `a step was not taken: ${said.body.why}`; };

      // The whole surface, seen from the side: the right edge is farther away.
      const bad = await lay({ corners: [{ x: 20, y: 20 }, { x: 160, y: 50 }, { x: 160, y: 110 }, { x: 20, y: 140 }], fit: 'fill' });
      if (bad) return fail(bad);
      await d.post({ action: 'canvas-ops', ops: [{ op: 'set-layer', frame, layer: id, style: { opacity: 0.5 } }] });
      const half = await d.files(frame);
      for (const [what, x, y, is] of [['red', 40, 50, [192, 64, 64]], ['green', 150, 65, [64, 192, 64]], ['blue', 40, 110, [64, 64, 192]], ['yellow', 150, 95, [192, 192, 64]], ['left of it', 12, 80, [128, 128, 128]], ['above it', 100, 30, [128, 128, 128]]] as const) {
        if (!near(half.png.at(x, y), is, 8)) return fail(`${what} at ${x},${y} is ${half.png.at(x, y).join(' ')}`);
        if (!near(half.svg.at(x, y), half.png.at(x, y), 3)) return fail(`SVG and PNG differ at ${what}: ${half.svg.at(x, y).join(' ')}`);
      }
      // What is farther away is smaller: the middle of the logo stands behind the middle of the surface.
      const change = Array.from({ length: 140 }, (_, i) => half.png.at(20 + i, 60)).findIndex((p) => p[1] > p[0]);
      if (change < 80) return fail(`the middle of the logo stands at ${change} of 140: no perspective`); // not-policy: 70 is the middle without perspective, 98 with it

      // In its own shape on a wide, flat surface: a square stays a square, in the middle.
      const wide = await lay({ corners: [{ x: 20, y: 40 }, { x: 180, y: 40 }, { x: 180, y: 120 }, { x: 20, y: 120 }], fit: 'inside', size: 0.5 });
      if (wide) return fail(wide);
      const shape = await d.files(frame), seen = (x: number, y: number): boolean => !near(shape.png.at(x, y), [128, 128, 128], 8);
      const across = Array.from({ length: 200 }, (_, x) => seen(x, 75)).filter(Boolean).length, down = Array.from({ length: 160 }, (_, y) => seen(95, y)).filter(Boolean).length;
      if (Math.abs(across - 40) > 1 || Math.abs(down - 40) > 1) return fail(`a square logo is ${across} wide and ${down} high`);

      const flat = await d.post({ action: 'canvas-ops', ops: [{ op: 'lay-off', frame, layer: id }] }), back = d.kept().frames[0]!.layers.find((l) => l.id === id)!;
      if (flat.status !== 200 || laidOf(back) || back.imageData !== undefined) return fail('the logo is not flat again');
      const again = await shot(Buffer.from(back.imageSrc!.split(',')[1]!, 'base64'));
      if (again.w !== file.w || back.at!.w !== back.at!.h) return fail('flat again it is not the original picture');
      ctx.recorder.event('design.logo-on-a-photo.c2', { seed: ctx.seed, change, across, down });
      return { ok: true as const };
    } finally { await d.close(); }
  },
}];
