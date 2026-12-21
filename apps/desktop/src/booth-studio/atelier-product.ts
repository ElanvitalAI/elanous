import policy from '../../../../graphs/policies/atelier-product.yaml';

export type AtelierLocale = 'en' | 'ko';

function invalid(field: string, expected: string): never {
  throw new Error(`atelier-product.yaml: ${field} ${expected}`);
}

function mapping(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field, 'must be a mapping');
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) invalid(field, 'must be a non-empty string');
  return value;
}

function names(value: unknown, field: string): Readonly<Record<AtelierLocale, string>> {
  const name = mapping(value, field);
  return { en: text(name.en, `${field}.en`), ko: text(name.ko, `${field}.ko`) };
}

function identifiers(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || !value.length) invalid(field, 'must be a non-empty list');
  const entries = value.map((entry, index) => text(entry, `${field}[${index}]`));
  if (new Set(entries).size !== entries.length) invalid(field, 'must contain distinct entries');
  return entries;
}

export function parseAtelierProduct(raw: unknown) {
  const root = mapping(raw, 'root');
  const app = mapping(root.app, 'app');
  const appNames = names(app.name, 'app.name');
  const appId = text(app.app_id, 'app.app_id');
  const artifactBase = text(app.artifact_base, 'app.artifact_base');
  const feedKey = text(app.feed_key, 'app.feed_key');
  if (!Array.isArray(root.packs) || !root.packs.length) invalid('packs', 'must be a non-empty list');
  const seen = new Set<string>();
  const packs = root.packs.map((rawPack, index) => {
    const field = `packs[${index}]`;
    const pack = mapping(rawPack, field);
    const id = text(pack.id, `${field}.id`);
    if (seen.has(id)) invalid(`${field}.id`, `duplicates ${id}`);
    seen.add(id);
    if (pack.default !== undefined && typeof pack.default !== 'boolean') invalid(`${field}.default`, 'must be a boolean');
    return {
      id,
      studio: text(pack.studio, `${field}.studio`),
      name: names(pack.name, `${field}.name`),
      default: pack.default === true,
    };
  });
  const defaults = packs.filter(pack => pack.default);
  const [defaultPack] = defaults;
  if (!defaultPack || defaults.length !== 1) invalid('packs.default', 'must select exactly one pack');

  const display = text(root.display, 'display');
  const displayFields = [...display.matchAll(/\{([^{}]*)\}/gu)].map(match => match[1]);
  if (!displayFields.includes('app') || !displayFields.includes('pack') || displayFields.some(field => field !== 'app' && field !== 'pack')) {
    invalid('display', 'must use {app} and {pack} as its only placeholders');
  }
  const core = identifiers(root.core, 'core');
  const shape = mapping(root.pack_shape, 'pack_shape');
  if (shape.kind !== 'market-plugin') invalid('pack_shape.kind', 'must be market-plugin');
  const parts = identifiers(shape.parts, 'pack_shape.parts');
  if (!parts.includes('weave-template') || !parts.includes('elan-bundle') || parts.some(part => part !== 'weave-template' && part !== 'elan-bundle')) {
    invalid('pack_shape.parts', 'must contain weave-template and elan-bundle');
  }

  // The display name is also a directory component. Validate both languages before opening a window.
  const displayName = (locale: AtelierLocale) => display.replace(/\{(app|pack)\}/gu, (_, field) => (
    field === 'app' ? appNames[locale] : defaultPack.name[locale]
  ));
  for (const locale of ['en', 'ko'] as const) {
    if (/[\\/:*?"<>|\x00-\x1f]|[. ]$/u.test(displayName(locale))) {
      invalid(`display.${locale}`, 'must be one plain folder name');
    }
  }

  return {
    core,
    packs,
    packShape: { kind: shape.kind, parts },
    appName: (locale: AtelierLocale) => appNames[locale],
    packName(id: string, locale: AtelierLocale): string {
      const pack = packs.find(candidate => candidate.id === id);
      if (!pack) invalid('packs.id', `has no pack named ${id}`);
      return pack.name[locale];
    },
    displayName,
    appId: () => appId,
    artifactBase: () => artifactBase,
    feedKey: () => feedKey,
    saveFolder: (locale: AtelierLocale = 'en') => displayName(locale),
  };
}

export type AtelierProduct = ReturnType<typeof parseAtelierProduct>;
export const atelierProduct = parseAtelierProduct(policy);
export const { appName, packName, displayName, appId, artifactBase, feedKey, saveFolder } = atelierProduct;
