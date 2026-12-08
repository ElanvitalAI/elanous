import { boothStrings, t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import type { SimWorldScenario } from '../types.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOOTH-STRINGS-KO', title: 'Korean booth strings', async run(ctx) {
    const actual = [boothStrings.default_locale, t('ko', 'status.assigned', { panel: '뒷벽', name: 'booth-photo.jpg' })];
    const expected = ['en', '뒷벽 ← booth-photo.jpg'];
    ctx.recorder.event('desktop.check', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
