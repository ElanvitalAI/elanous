import { boothStrings, currentLocale, handleLocaleEvent, t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { boothStringShards, parseBoothStringShards } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import index from '../../../../graphs/policies/booth-studio-strings.yaml';
import type { SimWorldScenario } from '../types.js';
import { parseHTML } from 'linkedom';
import { localizeStudioText } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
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
    // Compare every statically imported shard entry with the production merged table.
    const problems: string[] = [];
    const declared = [...index.shards].sort();
    const imported = Object.keys(boothStringShards).sort();
    if (JSON.stringify(declared) !== JSON.stringify(imported)) problems.push(`shards: expected ${JSON.stringify(declared)}, observed ${JSON.stringify(imported)}`);
    for (const locale of ['en', 'ko'] as const) {
      const entries: Record<string, string> = {};
      for (const [name, raw] of Object.entries(boothStringShards)) {
        const shard = raw as { locales: Record<'en' | 'ko', Record<string, string>> };
        for (const [key, value] of Object.entries(shard.locales[locale])) {
          if (Object.hasOwn(entries, key)) problems.push(`${locale}.${key}: expected one shard, observed duplicate in ${name}`);
          entries[key] = value;
        }
      }
      const keys = [...new Set([...Object.keys(entries), ...Object.keys(boothStrings.locales[locale])])].sort();
      for (const key of keys) {
        if (entries[key] !== boothStrings.locales[locale][key]) problems.push(`${locale}.${key}: expected ${JSON.stringify(entries[key])}, observed ${JSON.stringify(boothStrings.locales[locale][key])}`);
      }
    }
    // A dropped shard can still form a valid pack if its index is dropped too.
    // Compare against the complete production table, not the reduced pack itself.
    const remaining = Object.fromEntries(Object.entries(boothStringShards).filter(([name]) => name !== 'editor'));
    const incomplete = parseBoothStringShards({ default_locale: index.default_locale, shards: Object.keys(remaining) }, remaining);
    const digest = async (table: Readonly<Record<string, string>>) => {
      const entries = Object.entries(table).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      const bytes = new TextEncoder().encode(JSON.stringify(entries));
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
    };
    for (const locale of ['en', 'ko'] as const) {
      const complete = boothStrings.locales[locale];
      const missing = incomplete.locales[locale];
      if (Object.keys(complete).length <= Object.keys(missing).length) problems.push(`${locale}: removing editor did not reduce the key count`);
      if (await digest(complete) === await digest(missing)) problems.push(`${locale}: removing editor did not change the SHA-256`);
    }
    // Exercise the actual DOM entry point on every current key, switching the same
    // document from the initial language to the language selected above. The raw
    // table provides the expectation for ordinary strings (including placeholders);
    // ui.title substitutes the product identity by design.
    const keys = [...new Set([...Object.keys(boothStrings.locales.en), ...Object.keys(boothStrings.locales.ko)])].sort();
    const { document } = parseHTML('<!doctype html><html><body></body></html>');
    const nodes = keys.map(key => {
      const el = document.createElement('span');
      el.setAttribute('data-i18n', key);
      document.body.appendChild(el);
      return el;
    });
    for (const locale of [initialLocale, switchedLocale]) {
      localizeStudioText(document, locale);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const expectedText = key === 'ui.title' ? (locale === 'en' ? 'Atelier · Pavilion' : '아뜰리에 · 파빌리온') : boothStrings.locales[locale][key];
        const observed = nodes[i]!.textContent;
        if (observed !== expectedText) problems.push(`render ${locale}.${key}: expected ${JSON.stringify(expectedText)}, observed ${JSON.stringify(observed)}`);
      }
    }
    const shard = (en: Record<string, string>, ko: Record<string, string>) => ({ locales: { en, ko } });
    const badCases: Array<{ name: string; shards: Record<string, unknown>; error: string }> = [
      { name: 'empty shard', shards: { editor: shard({}, {}), status: shard({ 'status.open': 'Open' }, { 'status.open': '열기' }) }, error: 'locales must not be empty' },
      { name: 'duplicate', shards: { editor: shard({ 'editor.open': 'Open' }, { 'editor.open': '열기' }), misc: shard({ 'editor.open': 'Open' }, { 'editor.open': '열기' }) }, error: 'duplicate key editor.open (already defined in editor)' },
      { name: 'prefix', shards: { editor: shard({ 'status.open': 'Open' }, { 'status.open': '열기' }) }, error: 'key status.open must start with editor.' },
      { name: 'missing locale key', shards: { editor: shard({ 'editor.open': 'Open' }, {}) }, error: 'missing key editor.open in ko' },
      { name: 'placeholder', shards: { editor: shard({ 'editor.open': 'Open {name}' }, { 'editor.open': '열기 {panel}' }) }, error: 'placeholder mismatch for editor.open' },
    ];
    for (const test of badCases) {
      let observed = 'no error';
      try { parseBoothStringShards({ default_locale: 'en', shards: Object.keys(test.shards) }, test.shards); }
      catch (error) { observed = error instanceof Error ? error.message : String(error); }
      if (!observed.includes(test.error)) problems.push(`${test.name}: expected error containing ${JSON.stringify(test.error)}, observed ${JSON.stringify(observed)}`);
    }
    ctx.recorder.event('desktop.shards', { expected: 'all shards merged; invalid shards rejected', observed: problems.length ? problems : 'all shards merged; invalid shards rejected' });
    ctx.recorder.event('desktop.check', { actual, expected });
    if (problems.length) return { ok: false, diff: problems.join('\n') };
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
