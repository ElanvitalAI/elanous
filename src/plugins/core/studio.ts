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
}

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
export function parseStudio(value: unknown, where = 'studio'): StudioDeclaration {
  const v = object(value, where, ['id', 'name', 'packs', 'look', 'home', 'menu', 'elans', 'weaves', 'access']);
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
  return { id: id(v.id, `${where}.id`), name: localized(v.name, `${where}.name`), packs: words(v.packs, `${where}.packs`), look: { theme: id(look.theme, `${where}.look.theme`), icon: id(look.icon, `${where}.look.icon`) }, home: id(v.home, `${where}.home`), menu, elans: words(v.elans, `${where}.elans`), weaves: words(v.weaves, `${where}.weaves`, weave), access: { mode: access.mode as StudioDeclaration['access']['mode'], ...(plans === undefined ? {} : { plans }), ...(features === undefined ? {} : { features }) } };
}

/** A studio may be a declaration alone: no `main` was written and the default entry file is not there. */
export function isDeclarationOnlyStudio(loaded: { manifest: { studio?: StudioDeclaration }; mainDeclared: boolean }, entryExists: boolean): boolean {
  return loaded.manifest.studio !== undefined && !loaded.mainDeclared && !entryExists;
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
  const basic: StudioDeclaration = { id: 'basic', name: { en: 'Basic' }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat', menu: rows.map((name) => ({ id: name.toLowerCase(), label: { en: name }, open: name.toLowerCase() })), elans: [], weaves: [], access: { mode: 'free' } };
  return [basic, ...Array.from(manifests, (manifest) => manifest.studio).filter((studio): studio is StudioDeclaration => studio !== undefined)];
}
