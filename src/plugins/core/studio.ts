// Shared by the command line and the web page. No React and no Node module here: the first has no web packages, the second runs in a browser.
export interface StudioDeclaration {
  id: string;
  name: { en: string; ko?: string };
  packs: string[];
  look: { theme: string; icon: string };
  home: string;
  menu: Array<{ id: string; label: { en: string; ko?: string }; open: string }>;
  elans: string[];
  weaves: string[];
  access: { mode: 'free' | 'part' | 'paid' | 'company' | 'hidden'; plans?: string[]; features?: Record<string, string> };
  /** Keep published declarations with availability=unavailable when taking a studio down; the public URL is its tombstone. */
  web?: { pictures: string[]; availability: 'available' | 'unavailable' };
  /** Starting works: fictional, editable JSON the studio opens with. Data only; nothing runs. */
  samples?: StudioSample[];
}
export interface StudioSample { id: string; name: { en: string; ko?: string }; input: Record<string, unknown> }

const modes = ['free', 'part', 'paid', 'company', 'hidden'] as const;
function object(value: unknown, where: string, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where}: ${JSON.stringify(value)} is not an object`);
  const result = value as Record<string, unknown>;
  for (const key of Object.keys(result)) if (!fields.includes(key)) throw new Error(`${where}.${key}: unknown field ${JSON.stringify(key)}`);
  return result;
}
function word(value: unknown, where: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${where}: ${JSON.stringify(value)} is not a non-empty string`);
  return value;
}
function id(value: unknown, where: string): string {
  const text = word(value, where);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(text)) throw new Error(`${where}: invalid id ${JSON.stringify(text)}`);
  return text;
}
const PLANS = ['free', 'pro', 'advanced'];
function plan(value: unknown, where: string): string {
  if (!PLANS.includes(value as string)) throw new Error(`${where}: ${JSON.stringify(value)} is not one of ${PLANS.join(', ')}`);
  return value as string;
}
function words(value: unknown, where: string, parse = id): string[] {
  if (!Array.isArray(value)) throw new Error(`${where}: ${JSON.stringify(value)} is not a list`);
  return value.map((item, i) => parse(item, `${where}[${i}]`));
}
function weave(value: unknown, where: string): string {
  const text = word(value, where);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:\/(?:[a-zA-Z0-9][a-zA-Z0-9._:-]*|\*))?$/.test(text)) throw new Error(`${where}: invalid weave ${JSON.stringify(text)}`);
  return text;
}
function localized(value: unknown, where: string): { en: string; ko?: string } {
  const v = object(value, where, ['en', 'ko']);
  return { en: word(v.en, `${where}.en`), ...(v.ko === undefined ? {} : { ko: word(v.ko, `${where}.ko`) }) };
}
function samples(value: unknown, where: string): StudioSample[] {
  if (!Array.isArray(value)) throw new Error(`${where}: ${JSON.stringify(value)} is not a list`);
  const seen = new Set<string>();
  return value.map((row, i) => {
    const path = `${where}[${i}]`;
    const r = object(row, path, ['id', 'name', 'input']);
    const sampleId = id(r.id, `${path}.id`);
    if (seen.has(sampleId)) throw new Error(`${path}.id: duplicate ${JSON.stringify(sampleId)}`);
    seen.add(sampleId);
    if (!r.input || typeof r.input !== 'object' || Array.isArray(r.input)) throw new Error(`${path}.input: ${JSON.stringify(r.input)} is not an object`);
    // Copy so one work never shares state with another or with the manifest.
    return { id: sampleId, name: localized(r.name, `${path}.name`), input: JSON.parse(JSON.stringify(r.input)) as Record<string, unknown> };
  });
}
export function parseStudio(value: unknown, where = 'studio'): StudioDeclaration {
  const v = object(value, where, ['id', 'name', 'packs', 'look', 'home', 'menu', 'elans', 'weaves', 'access', 'web', 'samples']);
  let web: StudioDeclaration['web'];
  if (v.web !== undefined) {
    const data = object(v.web, `${where}.web`, ['pictures', 'availability']);
    if (data.availability !== 'available' && data.availability !== 'unavailable') throw new Error(`${where}.web.availability: expected available or unavailable`);
    const pictures = words(data.pictures, `${where}.web.pictures`, (value, path) => {
      const text = word(value, path);
      if (/^\/app\/studio-art\/[a-zA-Z0-9._-]+\.(?:svg|png|jpg|webp)$/.test(text)) return text;
      let url: URL;
      try { url = new URL(text); } catch { throw new Error(`${path}: expected an HTTPS URL or studio image path`); }
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error(`${path}: expected an HTTPS URL`);
      return text;
    });
    web = { pictures, availability: data.availability };
  }
  const look = object(v.look, `${where}.look`, ['theme', 'icon']);
  const access = object(v.access, `${where}.access`, ['mode', 'plans', 'features']);
  if (!modes.includes(access.mode as typeof modes[number])) throw new Error(`${where}.access.mode: ${JSON.stringify(access.mode)} is not one of ${modes.join(', ')}`);
  if (!Array.isArray(v.menu)) throw new Error(`${where}.menu: ${JSON.stringify(v.menu)} is not a list`);
  const menu = v.menu.map((row, i) => {
    const path = `${where}.menu[${i}]`;
    const r = object(row, path, ['id', 'label', 'open']);
    return { id: id(r.id, `${path}.id`), label: localized(r.label, `${path}.label`), open: id(r.open, `${path}.open`) };
  });
  const plans = access.plans === undefined ? undefined : words(access.plans, `${where}.access.plans`, plan);
  if (plans?.length === 0) throw new Error(`${where}.access.plans: [] names no plan`);
  let features: Record<string, string> | undefined;
  if (access.features !== undefined) {
    if (!access.features || typeof access.features !== 'object' || Array.isArray(access.features)) throw new Error(`${where}.access.features: ${JSON.stringify(access.features)} is not an object`);
    features = Object.fromEntries(Object.entries(access.features).map(([key, value]) => {
      const path = `${where}.access.features.${key}`;
      return [id(key, path), typeof value === 'string' ? plan(value, path) : plan(object(value, path, ['plan']).plan, `${path}.plan`)];
    }));
  }
  return { id: id(v.id, `${where}.id`), name: localized(v.name, `${where}.name`), packs: words(v.packs, `${where}.packs`), look: { theme: id(look.theme, `${where}.look.theme`), icon: id(look.icon, `${where}.look.icon`) }, home: id(v.home, `${where}.home`), menu, elans: words(v.elans, `${where}.elans`), weaves: words(v.weaves, `${where}.weaves`, weave), access: { mode: access.mode as StudioDeclaration['access']['mode'], ...(plans === undefined ? {} : { plans }), ...(features === undefined ? {} : { features }) }, ...(web === undefined ? {} : { web }), ...(v.samples === undefined ? {} : { samples: samples(v.samples, `${where}.samples`) }) };
}

/** A studio may be a declaration alone: no `main` was written and the default entry file is not there. */
export function isDeclarationOnlyStudio(loaded: { manifest: { studio?: StudioDeclaration }; mainDeclared: boolean }, entryExists: boolean): boolean {
  return loaded.manifest.studio !== undefined && !loaded.mainDeclared && !entryExists;
}

export function unknownStudioPacks(studio: StudioDeclaration, available: Iterable<string>): string[] {
  const known = new Set(available);
  return studio.packs.flatMap((pack, i) => known.has(pack) ? [] : [`studio.packs[${i}]: unknown ${JSON.stringify(pack)}`]);
}

export interface StudioKnown { packs: Iterable<string>; screens: Iterable<string>; elans: Iterable<string>; themes: Iterable<string> }
export function studioProblems(studio: StudioDeclaration, known: StudioKnown): string[] {
  const problems: string[] = [];
  const check = (values: Array<[string, string]>, available: Iterable<string>) => {
    const set = new Set(available);
    for (const [place, value] of values) if (!set.has(value)) problems.push(`${place}: unknown ${JSON.stringify(value)}`);
  };
  check(studio.packs.map((v, i) => [`studio.packs[${i}]`, v]), known.packs);
  check([['studio.home', studio.home], ...studio.menu.map((r, i): [string, string] => [`studio.menu[${i}].open`, r.open])], known.screens);
  check(studio.elans.map((v, i) => [`studio.elans[${i}]`, v]), known.elans);
  check([['studio.look.theme', studio.look.theme]], known.themes);
  return problems;
}

export function listStudios(manifests: Iterable<{ studio?: StudioDeclaration }>): StudioDeclaration[] {
  const rows = ['Chat', 'Terminal', 'Browser', 'Automations'];
  const basic: StudioDeclaration = { id: 'basic', name: { en: 'Basic' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: rows.map((name) => ({ id: name.toLowerCase(), label: { en: name }, open: name.toLowerCase() })), elans: [], weaves: [], access: { mode: 'free' }, web: { pictures: ['/app/studio-art/basic.svg'], availability: 'available' } };
  return [basic, ...Array.from(manifests, (manifest) => manifest.studio).filter((studio): studio is StudioDeclaration => studio !== undefined)];
}

export function validatePublicStudios(manifests: Array<{ studio?: StudioDeclaration }>): StudioDeclaration[] {
  const ids = new Set<string>(['basic']);
  for (const { studio } of manifests) {
    if (!studio) continue;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(studio.id)) throw new Error(`invalid studio id: ${studio.id}`);
    if (ids.has(studio.id)) throw new Error(`duplicate studio: ${studio.id}`);
    ids.add(studio.id);
  }
  const studios = listStudios(manifests).filter(s => s.access.mode !== 'hidden' && s.access.mode !== 'company');
  for (const studio of studios) {
    if (!studio.web || (studio.web.availability === 'available' && studio.web.pictures.length === 0)) {
      throw new Error(`public studio ${studio.id} needs web availability and pictures`);
    }
  }
  return studios;
}
