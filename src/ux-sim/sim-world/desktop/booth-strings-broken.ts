import { parseBoothStrings, parseBoothStringShards, t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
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
    const shardCases: Array<() => unknown> = [
      () => parseBoothStringShards({ default_locale: 'en' }, {
        settings: { locales: { en: { 'settings.a': 'A' }, ko: { 'settings.a': '가' } } },
        misc: { locales: { en: { 'settings.a': 'Dup' }, ko: { 'settings.a': '중복' } } },
      }),
      () => parseBoothStringShards({ default_locale: 'en' }, {
        settings: { locales: { en: { 'canvas.a': 'A' }, ko: { 'canvas.a': '가' } } },
      }),
    ];
    const shardErrors = shardCases.map((fn) => { try { fn(); return ''; } catch (e) { return String(e); } });
    const warnings: string[] = [];
    const old = console.warn;
    let unknown: string;
    try { console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); }; unknown = t('ko', 'missing'); } finally { console.warn = old; }
    const ok = errors[0]!.includes('missing key')
      && errors[1]!.includes('placeholder mismatch')
      && errors[2]!.includes('default_locale')
      && errors[3]!.includes('empty')
      && shardErrors[0]!.includes('duplicate key')
      && shardErrors[1]!.includes('must start with settings.')
      && unknown === 'missing'
      && warnings.length === 1;
    ctx.recorder.event('desktop.check', { errors, shardErrors, unknown, warnings });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ errors, shardErrors, unknown, warnings }) };
  },
}];
