// DESIGN-LOGO-ON-A-PHOTO-C1 — the surface stays as it was marked: pulled, kept, opened again, taken back. Crossed, flat and turned-over corners are refused,
// and a corner pulled over the others stays where it last could be. What the board keeps are fields every version since 0.5.1 knows.
import type { DesignFrame } from '../../../design/design-model.js';
import { cornersOf } from '../../../design/canvas-ops.js';
import { laidOf } from '../../../design/embeds/laid.js';
import type { SimWorldScenario } from '../types.js';
import { fail, fourFields, greyPhoto, near, openDesk } from './design-logo-on-a-photo-desk.js';

const KNOWN = ['id', 'name', 'kind', 'at', 'imageSrc', 'imageData', 'style', 'tokenRefs'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-LOGO-ON-A-PHOTO-C1',
  title: 'Design: the four corners of a logo on a photo are kept, opened again and taken back; impossible ones are refused',
  async run(ctx) {
    const d = await openDesk(ctx.universeRoot, ctx.seed, 'logo-on-photo-c1');
    try {
      await d.open();
      const came = await d.photoAndLogo(await greyPhoto(), await fourFields());
      if (came) return fail(came);
      const frame = (): DesignFrame => d.kept().frames[0]!, id = d.logo()!.id, now = (): number[] => cornersOf(frame(), id)!.flatMap((p) => [p.x, p.y]), first = now();
      const [l, t, r, , , b] = first as [number, number, number, number, number, number];
      for (const [what, c] of [['crossed', [l, t, r, b, r, t, l, b]], ['on one line', [l, t, l, (t + b) / 2, l, b, r, b]], ['turned over', [r, t, l, t, l, b, r, b]], ['three', [l, t, r, t, r, b]], ['no numbers', [l, t, r, t, r, b, 'x', 'y']]] as const) {
        const corners = Array.from({ length: c.length / 2 }, (_, i) => ({ x: c[i * 2], y: c[i * 2 + 1] })), said = await d.post({ action: 'canvas-ops', ops: [{ op: 'lay-on', frame: frame().id, layer: id, corners }] });
        if (said.status === 200) return fail(`corners that are ${what} were taken`);
        if (!/corners must go round/u.test(said.body.why ?? '')) return fail(`corners that are ${what}: no reason was given (${said.body.why})`);
      }
      if (!near(now(), first, 0)) return fail('a refused step changed the corners');
      await d.pull(1, -(r - l) * 2, b - t); // far over the other corners, in one pull
      if (!near(now(), first, 0)) return fail('a corner pulled over the others was kept');

      await d.pull(1, 24, 16);
      const pulled = first.map((n, i) => n + (i === 2 ? 24 : i === 3 ? 16 : 0));
      if (!await d.until(() => d.ready() && !near(now(), first, 1))) return fail('the pulled corner was not kept');
      if (!near(now(), pulled, 0.11)) return fail(`kept ${now().join(' ')}, pulled to ${pulled.join(' ')}`);
      const strange = Object.keys(d.logo()!).filter((k) => !KNOWN.includes(k));
      if (strange.length) return fail(`an older version does not know: ${strange.join(' ')}`);

      await d.again();
      await d.press(d.host.querySelector(`[data-el="design.studio.layer"][data-layer-id="${id}"]`));
      const line = d.el('quad-outline')?.getAttribute('points')?.split(/[ ,]/u).map(Number);
      if (!line || !near(line, pulled, 0.11)) return fail(`opened again the surface is ${line?.join(' ')}`);
      const undone = await d.post({ action: 'undo' });
      if (undone.status !== 200 || !near(now(), first, 0.01) || !laidOf(d.logo()!)) return fail('one step back does not bring the corners back');
      if (!d.ready()) return fail('after one step back the finished picture belongs to other corners');
      ctx.recorder.event('design.logo-on-a-photo.c1', { seed: ctx.seed, corners: pulled });
      return { ok: true as const };
    } finally { await d.close(); }
  },
}];
