import pack from '../../../../graphs/policies/booth-studio-strings.yaml';

import { atelierProduct, type AtelierLocale, type AtelierProduct } from './atelier-product.js';

export type BoothLocale = AtelierLocale;
export interface BoothStrings { readonly default_locale: BoothLocale; readonly locales: Readonly<Record<BoothLocale, Readonly<Record<string, string>>>> }
export interface LocaleStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
const storageKey = 'booth.locale';
const mapping = (value: unknown, path: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`booth-studio-strings.yaml: ${path} must be a mapping`);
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
export const boothStrings = parseBoothStrings(pack);
export function t(locale: BoothLocale, key: string, vars: Readonly<Record<string, string | number>> = {}, product: AtelierProduct = atelierProduct): string {
  const table = boothStrings.locales[locale];
  if (!table) throw new Error(`Unknown locale: ${locale}`);
  if (!Object.hasOwn(table, key)) { console.warn(`booth-studio-strings: unknown key ${key}`); return key; }
  return table[key]!.replace(/\{([a-zA-Z_][\w]*)\}/gu, (match, name: string) => {
    if (key === 'ui.title' && name === 'display') return product.displayName(locale);
    return Object.hasOwn(vars, name) ? String(vars[name]) : match;
  });
}
export function currentLocale(storage: LocaleStorage): BoothLocale {
  const saved = storage.getItem(storageKey);
  return saved === 'en' || saved === 'ko' ? saved : boothStrings.default_locale;
}
export function handleLocaleEvent(event: { type: string; locale: string }, storage: LocaleStorage): { ok: boolean; reason: string; notes: string[] } {
  if (event.type !== 'booth.locale.changed' || (event.locale !== 'en' && event.locale !== 'ko')) return { ok: false, reason: 'Invalid locale event', notes: ['Language was not changed'] };
  storage.setItem(storageKey, event.locale);
  return { ok: true, reason: 'Locale saved', notes: [`Language set to ${event.locale}`] };
}
