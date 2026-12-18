import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { SimWorldScenario } from '../types.js';

type Loader = typeof import('../../../../apps/desktop/src/booth-studio/booth-strings.js');

// Independently hashed sorted [key, value] pairs from the single YAML at 690a002d87ea.
const original = {
  en: '805761664f34cc8f16caf224d2be22d6e3952103798054abee0615f41f87b738',
  ko: '2db02caeefeeda6f02f6927e3bbdf7bba26c1bffe9651ed1011989adb609e357',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-STRINGS-SHARDS',
  title: 'Atelier string shards preserve English and Korean and reject malformed inputs',
  async run(ctx) {
    const build = await Bun.build({
      entrypoints: [new URL('../../../../apps/desktop/src/booth-studio/booth-strings.ts', import.meta.url).pathname],
      target: 'browser', format: 'cjs',
    });
    assert.equal(build.outputs.length, 1);
    const js = await build.outputs[0]!.text();
    assert.doesNotMatch(js, /node:fs|readFile|Bun\.file|fetch\s*\(/u);
    // Execute the standalone bundle without require, Bun, or network access.
    const mod = { exports: {} as Loader };
    runInNewContext(js, { module: mod, exports: mod.exports });
    const { boothStrings, boothStringShards, currentLocale, handleLocaleEvent, t, parseBoothStringShards } = mod.exports;
    assert.deepEqual(Object.keys(boothStringShards).sort(), [
      'brand', 'canvas', 'concept', 'editor', 'error', 'misc', 'settings', 'status', 'storyboard', 'tour', 'ui',
    ]);
    assert.deepEqual(Object.keys(boothStrings.locales).sort(), ['en', 'ko']);
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(join(ctx.universeRoot, key)) ?? null,
      setItem: (key: string, value: string) => { store.set(join(ctx.universeRoot, key), value); },
    };
    assert.equal(currentLocale(storage), 'en');
    for (const locale of ['en', 'ko'] as const) {
      assert.equal(handleLocaleEvent({ type: 'booth.locale.changed', locale }, storage).ok, true);
      assert.equal(currentLocale(storage), locale);
      assert.equal(t(currentLocale(storage), 'editor.open'), locale === 'en' ? 'Edit photo…' : '사진 편집…');
      // The only addition since the split at da740025 is checked separately.
      const { 'status.gen3dProviderCreditOut': credit, ...table } = boothStrings.locales[locale];
      assert.equal(credit, locale === 'en' ? 'Class credit ran out — ask your instructor.' : '크레딧 부족(관리자에게 문의)');
      const keys = Object.keys(table).sort();
      const sha256 = createHash('sha256').update(JSON.stringify(keys.map(key => [key, table[key]]))).digest('hex');
      ctx.recorder.event('atelier.move', { locale, count: keys.length, sha256 });
      assert.equal(keys.length, 698);
      assert.equal(sha256, original[locale]);
    }

    const pack = (key: string, ko: string | null = '편집 {name}') => ({
      locales: { en: { [key]: 'Edit {name}' }, ko: ko === null ? {} : { [key]: ko } },
    });
    const load = (editor: ReturnType<typeof pack>, misc = pack('panel.back')) =>
      parseBoothStringShards({ default_locale: 'en' }, { editor, misc });
    const valid = pack('editor.open');
    assert.equal(load(valid).locales.en['editor.open'], 'Edit {name}');
    assert.throws(() => load(valid, valid), /duplicate key editor\.open/u);
    assert.throws(() => load(pack('canvas.run')), /must start with editor\./u);
    assert.throws(() => load(pack('editor.open', null)), /missing key editor\.open in ko/u);
    assert.throws(() => load(pack('editor.open', '편집 {other}')), /placeholder mismatch for editor\.open/u);
    return { ok: true };
  },
}];
