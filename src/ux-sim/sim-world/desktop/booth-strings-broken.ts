import { parseBoothStrings, t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import type { SimWorldScenario } from '../types.js';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOOTH-STRINGS-BROKEN', title: 'Broken packs fail closed', async run(ctx) {
    const cases: unknown[] = [
      { default_locale: 'ko', locales: { en: { a: 'Hi' }, ko: {} } },
      { default_locale: 'ko', locales: { en: { a: '{name}' }, ko: { a: '{other}' } } },
      { default_locale: 'fr', locales: { en: { a: 'Hi' }, ko: { a: '안녕' } } },
      { default_locale: 'ko', locales: { en: { a: 'Hi' }, ko: { a: ' ' } } },
    ];
    const errors = cases.map((x) => { try { parseBoothStrings(x); return ''; } catch (e) { return String(e); } });
    const warnings: string[] = [];
    const old = console.warn;
    let unknown: string;
    try { console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); }; unknown = t('ko', 'missing'); } finally { console.warn = old; }
    const ok = errors[0]!.includes('missing key') && errors[1]!.includes('placeholder mismatch') && errors[2]!.includes('default_locale') && errors[3]!.includes('empty') && unknown === 'missing' && warnings.length === 1;
    ctx.recorder.event('desktop.check', { errors, unknown, warnings });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ errors, unknown, warnings }) };
  },
}];
