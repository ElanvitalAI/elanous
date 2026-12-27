import index from '../../../../graphs/policies/booth-studio-strings.yaml';
import brandShard from '../../../../graphs/policies/booth-studio-strings/brand.yaml';
import canvasShard from '../../../../graphs/policies/booth-studio-strings/canvas.yaml';
import conceptWordsShard from '../../../../graphs/policies/booth-studio-strings/concept-words.yaml';
import conceptShard from '../../../../graphs/policies/booth-studio-strings/concept.yaml';
import editorShard from '../../../../graphs/policies/booth-studio-strings/editor.yaml';
import editShard from '../../../../graphs/policies/booth-studio-strings/edit.yaml';
import errorShard from '../../../../graphs/policies/booth-studio-strings/error.yaml';
import lookShard from '../../../../graphs/policies/booth-studio-strings/look.yaml';
import formsShard from '../../../../graphs/policies/booth-studio-strings/forms.yaml';
import miscShard from '../../../../graphs/policies/booth-studio-strings/misc.yaml';
import projectShard from '../../../../graphs/policies/booth-studio-strings/project.yaml';
import settingsShard from '../../../../graphs/policies/booth-studio-strings/settings.yaml';
import shelfShard from '../../../../graphs/policies/booth-studio-strings/shelf.yaml';
import setupShard from '../../../../graphs/policies/booth-studio-strings/setup.yaml';
import statusShard from '../../../../graphs/policies/booth-studio-strings/status.yaml';
import storyboardShard from '../../../../graphs/policies/booth-studio-strings/storyboard.yaml';
import promoShard from '../../../../graphs/policies/booth-studio-strings/promo.yaml';
import tourShard from '../../../../graphs/policies/booth-studio-strings/tour.yaml';
import uiShard from '../../../../graphs/policies/booth-studio-strings/ui.yaml';
import proposalShard from '../../../../graphs/policies/booth-studio-strings/proposal.yaml';
import weaveRunShard from '../../../../graphs/policies/booth-studio-strings/weave-run.yaml';

import { atelierProduct, type AtelierLocale, type AtelierProduct } from './atelier-product.js';

export type BoothLocale = AtelierLocale;
export interface BoothStrings { readonly default_locale: BoothLocale; readonly locales: Readonly<Record<BoothLocale, Readonly<Record<string, string>>>> }
export interface LocaleStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
const storageKey = 'booth.locale';
const miscShardName = 'misc';
const mapping = (value: unknown, path: string, source = 'booth-studio-strings.yaml'): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${source}: ${path} must be a mapping`);
  return value as Record<string, unknown>;
};
const placeholders = (s: string): string[] => [...new Set([...s.matchAll(/\{([a-zA-Z_][\w]*)\}/gu)].map((m) => m[1]!))].sort();
export function parseBoothStrings(raw: unknown): BoothStrings {
  const root = mapping(raw, 'root');
  const locales = mapping(root.locales, 'locales');
  const en = mapping(locales.en, 'locales.en');
  const ko = mapping(locales.ko, 'locales.ko');
  if (root.default_locale !== 'en' && root.default_locale !== 'ko') throw new Error('booth-studio-strings.yaml: default_locale must name an existing locale en or ko');
  const keys = new Set([...Object.keys(en), ...Object.keys(ko)]);
  if (!keys.size) throw new Error('booth-studio-strings.yaml: locales must not be empty');
  for (const key of keys) {
    for (const [locale, table] of [['en', en], ['ko', ko]] as const) {
      if (!Object.hasOwn(table, key)) throw new Error(`booth-studio-strings.yaml: missing key ${key} in ${locale}`);
      if (typeof table[key] !== 'string' || !(table[key] as string).trim()) throw new Error(`booth-studio-strings.yaml: empty or invalid string ${locale}.${key}`);
    }
    if (JSON.stringify(placeholders(en[key] as string)) !== JSON.stringify(placeholders(ko[key] as string))) throw new Error(`booth-studio-strings.yaml: placeholder mismatch for ${key}`);
  }
  return { default_locale: root.default_locale, locales: { en: en as Record<string, string>, ko: ko as Record<string, string> } };
}
export function parseBoothStringShards(indexRaw: unknown, shardsRaw: Readonly<Record<string, unknown>>): BoothStrings {
  const root = mapping(indexRaw, 'root');
  if (root.default_locale !== 'en' && root.default_locale !== 'ko') throw new Error('booth-studio-strings.yaml: default_locale must name an existing locale en or ko');
  const shards = mapping(shardsRaw, 'shards');
  const providedNames = Object.keys(shards);
  if (!providedNames.length) throw new Error('booth-studio-strings.yaml: shards must not be empty');
  if (root.shards !== undefined) {
    if (!Array.isArray(root.shards) || !root.shards.every((name) => typeof name === 'string' && name.trim().length > 0)) {
      throw new Error('booth-studio-strings.yaml: shards must list shard names');
    }
    const declared = root.shards as string[];
    const uniqueDeclared = new Set(declared);
    if (uniqueDeclared.size !== declared.length || uniqueDeclared.size !== providedNames.length || !providedNames.every((name) => uniqueDeclared.has(name))) {
      throw new Error('booth-studio-strings.yaml: shards index must match imported shards');
    }
  }
  const en: Record<string, string> = {};
  const ko: Record<string, string> = {};
  const seenInShard = new Map<string, string>();
  for (const shardName of providedNames) {
    const source = `booth-studio-strings/${shardName}.yaml`;
    const shardRoot = mapping(shards[shardName], 'root', source);
    if (Object.hasOwn(shardRoot, 'default_locale')) throw new Error(`${source}: default_locale belongs only in booth-studio-strings.yaml`);
    const locales = mapping(shardRoot.locales, 'locales', source);
    const shardEn = mapping(locales.en, 'locales.en', source);
    const shardKo = mapping(locales.ko, 'locales.ko', source);
    const keys = new Set([...Object.keys(shardEn), ...Object.keys(shardKo)]);
    if (!keys.size) throw new Error(`${source}: locales must not be empty`);
    for (const key of keys) {
      if (shardName !== miscShardName && !key.startsWith(`${shardName}.`)) {
        throw new Error(`${source}: key ${key} must start with ${shardName}.`);
      }
      const existing = seenInShard.get(key);
      if (existing !== undefined) {
        throw new Error(`${source}: duplicate key ${key} (already defined in ${existing})`);
      }
      for (const [locale, table] of [['en', shardEn], ['ko', shardKo]] as const) {
        if (!Object.hasOwn(table, key)) throw new Error(`${source}: missing key ${key} in ${locale}`);
        if (typeof table[key] !== 'string' || !(table[key] as string).trim()) throw new Error(`${source}: empty or invalid string ${locale}.${key}`);
      }
      if (JSON.stringify(placeholders(shardEn[key] as string)) !== JSON.stringify(placeholders(shardKo[key] as string))) {
        throw new Error(`${source}: placeholder mismatch for ${key}`);
      }
      seenInShard.set(key, shardName);
      en[key] = shardEn[key] as string;
      ko[key] = shardKo[key] as string;
    }
  }
  return parseBoothStrings({ default_locale: root.default_locale, locales: { en, ko } });
}
export const boothStringShards: Readonly<Record<string, unknown>> = {
  brand: brandShard,
  canvas: canvasShard,
  concept: conceptShard,
  'concept-words': conceptWordsShard,
  editor: editorShard,
  edit: editShard,
  error: errorShard,
  look: lookShard,
  forms: formsShard,
  misc: miscShard,
  project: projectShard,
  settings: settingsShard,
  shelf: shelfShard,
  setup: setupShard,
  status: statusShard,
  storyboard: storyboardShard,
  promo: promoShard,
  tour: tourShard,
  ui: uiShard,
  proposal: proposalShard,
  'weave-run': weaveRunShard,
};
export const boothStrings = parseBoothStringShards(index, boothStringShards);
export function t(locale: BoothLocale, key: string, vars: Readonly<Record<string, string | number>> = {}, product: AtelierProduct = atelierProduct): string {
  if (key.startsWith('panel.') && Object.hasOwn(boothStrings.locales[locale], `forms.${key.slice(6)}`)) key = `forms.${key.slice(6)}`;
  if (key === 'forms.removed' && typeof vars.panels === 'string') vars = { ...vars, panels: vars.panels.split(', ').map(id => t(locale, `panel.${id}`)).join(', ') };
  const table = boothStrings.locales[locale];
  if (!table) throw new Error(`Unknown locale: ${locale}`);
  if (!Object.hasOwn(table, key)) { console.warn(`booth-studio-strings: unknown key ${key}`); return key; }
  return table[key]!.replace(/\{([a-zA-Z_][\w]*)\}/gu, (match, name: string) => {
    if (key === 'ui.title' && name === 'display') return product.displayName(locale);
    return Object.hasOwn(vars, name) ? String(vars[name]) : match;
  });
}
export function localizeStudioText(doc: Document, locale: BoothLocale, product: AtelierProduct = atelierProduct): void {
  for (const el of doc.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t(locale, el.getAttribute('data-i18n')!, {}, product);
}
export function studioLaunchLocale(search: string): BoothLocale {
  const locale = new URLSearchParams(search).get('locale');
  return locale === 'en' || locale === 'ko' ? locale : boothStrings.default_locale;
}
export function currentLocale(storage: Pick<LocaleStorage, 'getItem'>, fallback = boothStrings.default_locale): BoothLocale {
  const saved = storage.getItem(storageKey);
  return saved === 'en' || saved === 'ko' ? saved : fallback;
}
export function handleLocaleEvent(event: { type: string; locale: string }, storage: LocaleStorage): { ok: boolean; reason: string; notes: string[] } {
  if (event.type !== 'booth.locale.changed' || (event.locale !== 'en' && event.locale !== 'ko')) return { ok: false, reason: 'Invalid locale event', notes: ['Language was not changed'] };
  storage.setItem(storageKey, event.locale);
  return { ok: true, reason: 'Locale saved', notes: [`Language set to ${event.locale}`] };
}
