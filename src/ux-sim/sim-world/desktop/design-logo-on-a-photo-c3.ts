// DESIGN-LOGO-ON-A-PHOTO-C3 — in the app: without a photo a plain sentence says what comes first; then the photo is dropped, the logo chosen, and four
// corners stand round it. A picture that is on the board already is laid on the photo by one button, and made flat by the same one.
import { laidOf } from '../../../design/embeds/laid.js';
import type { SimWorldScenario } from '../types.js';
import { fail, fourFields, greyPhoto, openDesk } from './design-logo-on-a-photo-desk.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-LOGO-ON-A-PHOTO-C3',
  title: 'Design: a photo and a logo come onto the board and the four corners are there to pull',
  async run(ctx) {
    const d = await openDesk(ctx.universeRoot, ctx.seed, 'logo-on-photo-c3');
    try {
      await d.open();
      if (!d.el('place-logo')) return fail('there is no button for a logo');
      await d.give(d.el('logo-choice')!, d.file(await fourFields(), 'mark.png'));
      if (!await d.until(() => d.host.querySelector('[role="status"]') !== null) || d.kept().frames.length) return fail('a logo without a photo: no sentence, or a screen was made');
      const came = await d.photoAndLogo(await greyPhoto(), await fourFields());
      if (came) return fail(came);
      if (!d.el('quad-outline')) return fail('the surface has no line');
      const names = new Set(d.all('corner-handle').map((h) => h.getAttribute('aria-label')));
      if (names.size !== 4) return fail('the four corners do not say which they are');
      if (d.el('handle')) return fail('the handles of a flat picture stand beside the corners');
      await d.press(d.el('corners-toggle'));
      if (!await d.until(() => d.logo() === undefined && d.all('corner-handle').length === 0)) return fail('the button does not make it flat');
      await d.press(d.el('corners-toggle'));
      if (!await d.until(() => d.ready() && d.all('corner-handle').length === 4)) return fail('a picture of the board cannot be laid on the photo');
      ctx.recorder.event('design.logo-on-a-photo.c3', { seed: ctx.seed, fit: laidOf(d.logo()!)!.fit });
      return { ok: true as const };
    } finally { await d.close(); }
  },
}];
