import { currentLocale, handleLocaleEvent } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import type { SimWorldScenario } from '../types.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOOTH-STRINGS-EVENT', title: 'Locale event survives reload', async run(ctx) {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
    handleLocaleEvent({ type: 'booth.locale.changed', locale: 'en' }, storage);
    const result = handleLocaleEvent({ type: 'booth.locale.changed', locale: 'ko' }, storage);
    const actual = [result.ok, data.get('booth.locale'), currentLocale(storage)];
    const expected = [true, 'ko', 'ko'];
    ctx.recorder.event('desktop.check', { actual, expected, result });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
