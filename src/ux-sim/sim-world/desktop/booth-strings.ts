import { boothStrings, currentLocale, handleLocaleEvent, t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import type { SimWorldScenario } from '../types.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOOTH-STRINGS-KO', title: 'Korean booth strings', async run(ctx) {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
    const initialLocale = currentLocale(storage);
    const enSample = [
      t(initialLocale, 'status.assigned', { panel: 'Back wall', name: 'booth-photo.jpg' }),
      t(initialLocale, 'editor.open'),
      t(initialLocale, 'panel.back'),
    ];
    handleLocaleEvent({ type: 'booth.locale.changed', locale: 'ko' }, storage);
    const switchedLocale = currentLocale(storage);
    const actual = [
      boothStrings.default_locale,
      initialLocale,
      switchedLocale,
      ...enSample,
      t(switchedLocale, 'status.assigned', { panel: '뒷벽', name: 'booth-photo.jpg' }),
      t(switchedLocale, 'editor.open'),
      t(switchedLocale, 'panel.back'),
    ];
    const expected = [
      'en',
      'en',
      'ko',
      'Back wall ← booth-photo.jpg',
      'Edit photo…',
      'Back wall',
      '뒷벽 ← booth-photo.jpg',
      '사진 편집…',
      '뒷벽',
    ];
    ctx.recorder.event('desktop.check', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
