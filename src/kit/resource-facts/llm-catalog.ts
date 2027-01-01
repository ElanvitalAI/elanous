// LLM-CATALOG-ONE (0.4.4 P0 · CEO 12-03 05:5x «LLM 하드코딩된 곳은 문제이니 제거 · 그래야 카탈로그를 흡수 에이전트로 업그레이드 가능»).
// The ONE reader of graphs/policies/llm/catalog.yaml — the single source of model facts (id · aliases · routes · context · price ·
// status · brain grade) and of the default-model slots code asks for by name.
//
// S: model id strings were written into code and policy YAML in 100+ places; an old alias (`or-neon`) silently ran another model.
// C: a new model release had no one file to change — an absorbing elan could not upgrade «the catalog» because there was none.
// Q: one validated, human-readable YAML that every path resolves through (alias | route | slot → model)?
// A: catalog.yaml ⊕ this reader. Code names a slot (`catalogModelId('claude.flagship')`) or a route (`catalogRouteModelId('terra')`),
//    never a model string. Policy YAML rows name a route (`{ route: or-hydrogen }`) and the llm pack expands it here.
// 세 얼굴: 관측 = `catalogSummary()` (one line per model) · 판단 근거 = catalog.yaml · 수복과 인계 = the shipped file unreadable or
//          invalid → the last good read of this process, else the copy built into the program, and one log line; any other file (env,
//          argument) or no copy → CatalogError naming the file and the key · old names stay as deprecated aliases.
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { debug } from '../../debug/log.js';

export const CATALOG_STATUSES = ['active', 'reserve', 'retired'] as const;
export const CATALOG_BRAIN_GRADES = ['apex', 'high', 'base', 'none'] as const;
export const CATALOG_CHANNELS = ['acp', 'api', 'cli', 'hand'] as const;
export const CATALOG_BILLINGS = ['subscription', 'credit'] as const;
export type CatalogStatus = typeof CATALOG_STATUSES[number];
export type CatalogBrainGrade = typeof CATALOG_BRAIN_GRADES[number];
export type CatalogChannel = typeof CATALOG_CHANNELS[number];
export type CatalogBilling = typeof CATALOG_BILLINGS[number];

export interface CatalogPrice { readonly input: number; readonly output: number; readonly cached_input?: number; readonly cache_write?: number }
export interface CatalogRoute {
  readonly name: string;
  /** The runtime provider that runs the route (hands.yaml provider vocabulary: openai-codex · claude · glm · openrouter · agy …). */
  readonly provider: string;
  readonly channel: CatalogChannel;
  readonly billing: CatalogBilling;
  /** The id sent on this route (defaults to the model's id). */
  readonly modelId: string;
  readonly account?: string;
  readonly payer?: string;
  readonly pool?: string;
  readonly deprecatedAliases: readonly string[];
  /** The catalog model id this route runs. */
  readonly model: string;
}
export interface CatalogModel {
  readonly id: string;
  readonly family: string;
  readonly version: string;
  readonly label: string;
  readonly aliases: readonly string[];
  readonly status: CatalogStatus;
  readonly brainGrade: CatalogBrainGrade;
  readonly context: number | null;
  readonly price: CatalogPrice | null;
  /** What the vendor's own plan counts per 10,000 tokens, for a plan that is measured in credits. */
  readonly planCredits?: { readonly input: number; readonly cached: number; readonly output: number };
  readonly thinking: boolean;
  readonly routes: readonly CatalogRoute[];
  readonly notes?: string;
}
export interface LlmCatalog {
  readonly path: string;
  readonly models: readonly CatalogModel[];
  readonly defaults: Readonly<Record<string, string>>;
  /** The file could not be used, so this is an earlier reading of it: a money guard that rests on it stays on. */
  readonly standIn?: 'last-read' | 'built-in';
}
/** What a name resolves to. kind route = a route name or one of its deprecated aliases (deprecated true). */
export interface CatalogResolution {
  readonly kind: 'model' | 'alias' | 'route' | 'slot';
  readonly model: CatalogModel;
  readonly route?: CatalogRoute;
  readonly deprecated: boolean;
}

export class CatalogError extends Error {
  constructor(readonly file: string, readonly problems: readonly string[]) {
    super(`LLM catalog invalid (${file}):\n  - ${problems.join('\n  - ')}`);
    this.name = 'CatalogError';
  }
}

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..'); // Node-safe (the desktop bundle loads this under Electron)
const shippedFile = join(REPO, 'graphs', 'policies', 'llm', 'catalog.yaml');
/** The catalog file. Env LLM_CATALOG_FILE overrides it (tests and sims point it at a scratch copy). */
export const llmCatalogFile = (): string => process.env.LLM_CATALOG_FILE?.trim() || shippedFile;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const strList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);

/** Validate a parsed catalog document. Pure: returns the catalog or every problem (file:key named). */
export function parseLlmCatalog(raw: unknown, path = 'catalog.yaml'): { catalog: LlmCatalog | null; problems: string[] } {
  const problems: string[] = [];
  const bad = (key: string, msg: string): void => { problems.push(`${key}: ${msg}`); };
  if (!isObj(raw)) return { catalog: null, problems: ['(root): not a mapping'] };
  if (raw.version !== 1) bad('version', 'must be 1');
  if (!isObj(raw.models) || !Object.keys(raw.models).length) { bad('models', 'must be a non-empty mapping'); return { catalog: null, problems }; }
  const pools = isObj(raw.pools) ? raw.pools : {};
  if (raw.pools !== undefined && !isObj(raw.pools)) bad('pools', 'must map providers to family → pool');
  for (const [provider, families] of Object.entries(pools))
    if (!isObj(families) || !Object.keys(families).length || !Object.values(families).every(isStr))
      bad(`pools.${provider}`, 'must map families to non-empty pool names');
  const models: CatalogModel[] = [];
  const names = new Map<string, string>(); // every id · alias · route name · deprecated alias → where it was declared
  const claim = (name: string, where: string): void => {
    const prev = names.get(name);
    if (prev) bad(where, `name «${name}» already declared at ${prev}`);
    else names.set(name, where);
  };
  for (const [id, m] of Object.entries(raw.models)) {
    const k = `models.${id}`;
    if (!isObj(m)) { bad(k, 'must be a mapping'); continue; }
    claim(id, k);
    for (const f of ['family', 'version', 'label'] as const) if (!isStr(m[f])) bad(`${k}.${f}`, 'must be a non-empty string');
    const aliases = m.aliases ?? [];
    if (!strList(aliases)) bad(`${k}.aliases`, 'must be a list of names');
    else aliases.forEach(a => claim(a, `${k}.aliases`));
    if (!CATALOG_STATUSES.includes(m.status as CatalogStatus)) bad(`${k}.status`, `must be one of ${CATALOG_STATUSES.join(' · ')}`);
    if (!CATALOG_BRAIN_GRADES.includes(m.brain_grade as CatalogBrainGrade)) bad(`${k}.brain_grade`, `must be one of ${CATALOG_BRAIN_GRADES.join(' · ')}`);
    if (m.context !== undefined && m.context !== null && !(isNum(m.context) && Number.isInteger(m.context) && m.context > 0)) bad(`${k}.context`, 'must be a positive integer (tokens) or absent');
    let price: CatalogPrice | null = null;
    if (m.price !== undefined && m.price !== null) {
      const p = m.price;
      if (!isObj(p) || !isNum(p.input) || !isNum(p.output)) bad(`${k}.price`, 'must be { input, output[, cached_input, cache_write] } (USD per 1M tokens)');
      else {
        for (const f of ['cached_input', 'cache_write'] as const) if (p[f] !== undefined && !isNum(p[f])) bad(`${k}.price.${f}`, 'must be a number');
        price = { input: p.input, output: p.output, ...(isNum(p.cached_input) ? { cached_input: p.cached_input } : {}), ...(isNum(p.cache_write) ? { cache_write: p.cache_write } : {}) };
      }
    }
    const pc = m.plan_credits;
    const credits = isObj(pc) && isNum(pc.input) && isNum(pc.cached) && isNum(pc.output) ? { input: pc.input, cached: pc.cached, output: pc.output } : null;
    if (pc !== undefined && !credits) bad(`${k}.plan_credits`, 'must be { input, cached, output } (credits per 10,000 tokens)');
    if (m.thinking !== undefined && typeof m.thinking !== 'boolean') bad(`${k}.thinking`, 'must be true or false');
    const routes: CatalogRoute[] = [];
    if (!Array.isArray(m.routes)) bad(`${k}.routes`, 'must be a list (empty for a retired model)');
    else {
      if (m.status === 'active' && !m.routes.length) bad(`${k}.routes`, 'an active model needs at least one route');
      m.routes.forEach((r, i) => {
        const rk = `${k}.routes[${i}]`;
        if (!isObj(r)) { bad(rk, 'must be a mapping'); return; }
        if (!isStr(r.name)) { bad(`${rk}.name`, 'must be a non-empty string'); return; }
        claim(r.name, rk);
        if (!isStr(r.provider)) bad(`${rk}.provider`, 'must be a non-empty string');
        if (!CATALOG_CHANNELS.includes(r.channel as CatalogChannel)) bad(`${rk}.channel`, `must be one of ${CATALOG_CHANNELS.join(' · ')}`);
        if (!CATALOG_BILLINGS.includes(r.billing as CatalogBilling)) bad(`${rk}.billing`, `must be one of ${CATALOG_BILLINGS.join(' · ')}`);
        if (r.model_id !== undefined && !isStr(r.model_id)) bad(`${rk}.model_id`, 'must be a non-empty string');
        for (const f of ['account', 'payer'] as const) if (r[f] !== undefined && !isStr(r[f])) bad(`${rk}.${f}`, 'must be a non-empty string');
        const dep = r.deprecated_aliases ?? [];
        if (!strList(dep)) bad(`${rk}.deprecated_aliases`, 'must be a list of names');
        else dep.forEach(a => claim(a, `${rk}.deprecated_aliases`));
        const families = pools[String(r.provider)];
        const pool = isObj(families) ? families[String(m.family)] : undefined;
        if (isStr(r.provider) && r.provider in pools && !isStr(pool)) bad(`${rk}.pool`, `no declared pool for family ${m.family}`);
        routes.push({
          name: r.name, provider: String(r.provider ?? ''), channel: r.channel as CatalogChannel, billing: r.billing as CatalogBilling,
          modelId: isStr(r.model_id) ? r.model_id : id, ...(isStr(r.account) ? { account: r.account } : {}), ...(isStr(r.payer) ? { payer: r.payer } : {}),
          ...(isStr(pool) ? { pool } : {}),
          deprecatedAliases: strList(dep) ? dep : [], model: id,
        });
      });
    }
    models.push({
      id, family: String(m.family ?? ''), version: String(m.version ?? ''), label: String(m.label ?? ''), aliases: strList(aliases) ? aliases : [],
      status: m.status as CatalogStatus, brainGrade: m.brain_grade as CatalogBrainGrade,
      context: isNum(m.context) ? m.context : null, price, ...(credits ? { planCredits: credits } : {}), thinking: m.thinking === true, routes, ...(isStr(m.notes) ? { notes: m.notes } : {}),
    });
  }
  const defaults: Record<string, string> = {};
  if (raw.defaults !== undefined) {
    if (!isObj(raw.defaults)) bad('defaults', 'must be a mapping slot → model id | alias | route');
    else for (const [slot, v] of Object.entries(raw.defaults)) {
      if (!isStr(v)) { bad(`defaults.${slot}`, 'must name a model id, alias or route'); continue; }
      const where = names.get(v);
      if (!where) bad(`defaults.${slot}`, `«${v}» is not a model id, alias or route in this catalog`);
      else if (where.includes('deprecated_aliases')) bad(`defaults.${slot}`, `«${v}» is a deprecated alias — name the route`);
      else {
        const target = models.find(m => m.id === v || m.aliases.includes(v) || m.routes.some(r => r.name === v));
        if (target?.status === 'retired') bad(`defaults.${slot}`, `«${v}» is retired`);
        defaults[slot] = v;
      }
    }
  }
  return problems.length ? { catalog: null, problems } : { catalog: { path, models, defaults }, problems: [] };
}

let lastShipped: LlmCatalog | null = null;
let standInSaid: string | null = null;
let cache: { file: string; sig: string; catalog: LlmCatalog } | null = null;
const statSig = (p: string): string => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}:${s.ino}`; } catch { return '-'; } };

function readCatalog(file: string): LlmCatalog {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch (e) {
    throw new CatalogError(file, [`unreadable (${(e as NodeJS.ErrnoException).code ?? String(e).slice(0, 80)})`]);
  }
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length) throw new CatalogError(file, doc.errors.map(x => x.message.slice(0, 200)));
  const { catalog, problems } = parseLlmCatalog(doc.toJS(), file);
  if (!catalog) throw new CatalogError(file, problems);
  return catalog;
}

/** The catalog as it was when the program was built: a bundler puts the file's content in place of this require, so the copy cannot be
 *  older than its build. Run from source it is the file itself, and a missing or broken file has no copy (null). */
function builtInCatalog(): LlmCatalog | null {
  try { return parseLlmCatalog(require('../../../graphs/policies/llm/catalog.yaml'), 'built-in catalog.yaml').catalog; } catch { return null; }
}

/** Read ⊕ validate the catalog (cached by the file's stat signature — an edit is seen on the next read). The shipped file has a
 *  stand-in when it cannot be used (above); every other file throws CatalogError. */
export function loadLlmCatalog(file = llmCatalogFile()): LlmCatalog {
  const sig = statSig(file);
  if (cache && cache.file === file && cache.sig === sig) return cache.catalog;
  let catalog: LlmCatalog;
  try { catalog = readCatalog(file); } catch (error) {
    if (file !== shippedFile) throw error;
    const last = lastShipped, copy = last ?? builtInCatalog();
    if (!copy) throw error;
    catalog = { ...copy, standIn: last ? 'last-read' : 'built-in' };
    if (standInSaid !== sig) debug.log('llm.catalog', 'stand-in', { file, using: catalog.standIn, message: String((error as Error).message).slice(0, 300) }, { level: 'warn' });
    standInSaid = sig;
  }
  if (file === shippedFile && !catalog.standIn) { lastShipped = catalog; standInSaid = null; }
  cache = { file, sig, catalog };
  return catalog;
}

/** Resolve a name: model id · alias · route name · deprecated route alias · defaults slot. undefined = not in the catalog. */
export function resolveCatalog(name: string, catalog: LlmCatalog = loadLlmCatalog()): CatalogResolution | undefined {
  const n = name.trim();
  if (!n) return undefined;
  for (const model of catalog.models) {
    if (model.id === n) return { kind: 'model', model, deprecated: false };
    if (model.aliases.includes(n)) return { kind: 'alias', model, deprecated: false };
    for (const route of model.routes) {
      if (route.name === n) return { kind: 'route', model, route, deprecated: false };
      if (route.deprecatedAliases.includes(n)) return { kind: 'route', model, route, deprecated: true };
    }
  }
  const slot = catalog.defaults[n];
  if (slot !== undefined) {
    const r = resolveCatalog(slot, catalog);
    return r ? { ...r, kind: 'slot' } : undefined;
  }
  return undefined;
}

const mustResolve = (name: string, catalog: LlmCatalog): CatalogResolution => {
  const r = resolveCatalog(name, catalog);
  if (!r) throw new CatalogError(catalog.path, [`«${name}» is not a model id, alias, route or defaults slot`]);
  return r;
};

/** The canonical model id a slot / alias / route names (e.g. a defaults slot → the provider's own model id). Throws when unknown. */
export function catalogModelId(name: string, catalog: LlmCatalog = loadLlmCatalog()): string {
  return mustResolve(name, catalog).model.id;
}

/** The route a name designates (a route name, a deprecated alias, or a slot that names a route). Throws when it is not a route. */
export function catalogRoute(name: string, catalog: LlmCatalog = loadLlmCatalog()): CatalogRoute {
  const r = mustResolve(name, catalog);
  if (!r.route) throw new CatalogError(catalog.path, [`«${name}» names a model, not a route`]);
  return r.route;
}

/** The id sent on a route (`or-glm` → `z-ai/glm-5.4` · `claude-acp` → `opus` · `terra` → the model id). */
export function catalogRouteModelId(name: string, catalog: LlmCatalog = loadLlmCatalog()): string {
  return catalogRoute(name, catalog).modelId;
}

/** Every deprecated route alias → its current route name (so an old ledger / directive name keeps working). */
export function catalogDeprecatedAliases(catalog: LlmCatalog = loadLlmCatalog()): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const m of catalog.models) for (const r of m.routes) for (const a of r.deprecatedAliases) out[a] = r.name;
  return out;
}

/** The catalog's models of one family (e.g. 'claude'), in file order. */
export function catalogFamily(family: string, catalog: LlmCatalog = loadLlmCatalog()): readonly CatalogModel[] {
  return catalog.models.filter(m => m.family === family);
}

let unreadableSaid = false;
/** `catalogFamily` for a table that is filled while its module loads: a catalog that cannot be read or is invalid gives no rows and one log
 *  line, so one file never keeps the program from starting. A caller that names a model still gets the CatalogError. */
export function catalogFamilyIfReadable(family: string): readonly CatalogModel[] {
  try { return catalogFamily(family); } catch (error) {
    if (!unreadableSaid) {
      unreadableSaid = true;
      debug.log('llm.catalog', 'unreadable-at-start', { file: llmCatalogFile(), message: String((error as Error)?.message ?? error).slice(0, 300) }, { level: 'warn' });
    }
    return [];
  }
}

/** One line per model — the observation face (`bun -e "console.log(require('./src/kit/resource-facts/llm-catalog.ts').catalogSummary())"`). */
export function catalogSummary(catalog: LlmCatalog = loadLlmCatalog()): string {
  return catalog.models.map(m => `${m.id}\t${m.status}\t${m.brainGrade}\t${m.routes.map(r => r.name + (r.deprecatedAliases.length ? `(was ${r.deprecatedAliases.join(',')})` : '')).join(' ') || '-'}`).join('\n');
}

/** The usage-row identity of a route; independent vendor pools never share a cooldown. */
export const routePayerKey = (route: CatalogRoute): string =>
  route.pool ? `${route.payer ?? route.provider}:${route.pool}` : route.payer ?? route.provider;
