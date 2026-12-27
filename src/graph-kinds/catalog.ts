// GRAPH-NODE-KIND-CATALOG (0.4.5 P0 · 대표 12-04 00:13 «코드 노드·판단 노드·LLM 노드를 다 써야 합니다»).
// S: node kinds live in four places (registry core 12 · kit 7 · graphs/units · edge grammar) and authors (graph wizard ·
//    Elan planning) receive a bare name list.
// C: with no «when to use», an author pours judgment, code and checks into one LLM node.
// A: graphs/catalog/node-kinds.yaml = one row per kind (when · avoid · inputs · outputs · example). This loader refuses a
//    catalog that drifts from the registry (a core / kit kind missing · an unregistered kind · a unit call that does not
//    resolve), pulls unit envelopes from the unit files (never copied), and renders the short form authors get.
// 세 얼굴: 관측 = `eln graph kinds [--json]` ⊕ debug graph.kinds catalog-refused / 판단 근거 = the YAML rows /
//          수복과 인계 = a refused catalog yields errors (authoring falls back to the bare name list · never guesses).
import { dirname, join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { BUILTIN_KIT_KINDS, HARNESS_CORE_KINDS } from './registry.js';
import { resolveGraphUnit } from '../self-implement/graph-unit-resolver.js';
import { loadVerbCatalog } from '../graph-runner/verb-catalog.js';

export type CatalogSource = 'core' | 'kit' | 'unit' | 'pattern';
const SOURCES: ReadonlySet<string> = new Set(['core', 'kit', 'unit', 'pattern']);

export interface CatalogGroup { readonly id: string; readonly label: string }

export interface CatalogKind {
  readonly kind: string;
  readonly source: CatalogSource;
  readonly group: string;
  readonly when: string;
  readonly avoid: string;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly exits?: readonly string[];
  readonly example: string;
}

export interface NodeKindCatalog {
  readonly path: string;
  readonly version: number;
  readonly briefMaxLines: number;
  readonly groups: readonly CatalogGroup[];
  readonly kinds: readonly CatalogKind[];
  /** The seven verbs (graphs/units/verbs/verbs.yaml) — listed by name and call, envelope from each unit file. */
  readonly verbs: readonly { readonly verb: string; readonly call: string; readonly aliases: readonly string[] }[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const strList = (v: unknown): string[] | null =>
  v === undefined ? [] : Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]).map((x) => x.trim()) : null;

export function defaultNodeKindCatalogPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'graphs', 'catalog', 'node-kinds.yaml');
}

/** Parse and check the catalog text against the registry. Errors are listed, never guessed around (catalog = null when any). */
export function parseNodeKindCatalog(text: string, path: string, repoRoot: string): { catalog: NodeKindCatalog | null; errors: string[] } {
  const errors: string[] = [];
  let raw: unknown;
  try { raw = parseYaml(text); } catch (e) { return { catalog: null, errors: [`${path}: YAML — ${e instanceof Error ? e.message : String(e)}`] }; }
  if (!isObj(raw)) return { catalog: null, errors: [`${path}: a mapping is required`] };
  const version = typeof raw.version === 'number' ? raw.version : null;
  if (version === null) errors.push('version: a number is required');
  const briefMaxLines = typeof raw.brief_max_lines === 'number' && Number.isInteger(raw.brief_max_lines) && raw.brief_max_lines > 0 ? raw.brief_max_lines : null;
  if (briefMaxLines === null) errors.push('brief_max_lines: a positive integer is required');
  const groups: CatalogGroup[] = [];
  for (const [i, g] of (Array.isArray(raw.groups) ? raw.groups : []).entries()) {
    const id = isObj(g) ? str(g.id) : null; const label = isObj(g) ? str(g.label) : null;
    if (!id || !label) { errors.push(`groups[${i}]: id and label are required`); continue; }
    groups.push({ id, label });
  }
  if (!groups.length) errors.push('groups: at least one group is required');
  const groupIds = new Set(groups.map((g) => g.id));
  const kinds: CatalogKind[] = [];
  const seen = new Set<string>();
  for (const [i, k] of (Array.isArray(raw.kinds) ? raw.kinds : []).entries()) {
    const at = `kinds[${i}]`;
    if (!isObj(k)) { errors.push(`${at}: a mapping is required`); continue; }
    const kind = str(k.kind); const source = str(k.source); const group = str(k.group);
    const when = str(k.when); const avoid = str(k.avoid); const example = str(k.example);
    if (!kind) { errors.push(`${at}: kind is required`); continue; }
    if (seen.has(kind)) errors.push(`${at}: ${kind} is listed twice`);
    seen.add(kind);
    if (!source || !SOURCES.has(source)) errors.push(`${at} ${kind}: source must be core | kit | unit | pattern`);
    if (!group || !groupIds.has(group)) errors.push(`${at} ${kind}: group ${group ?? '-'} is not declared in groups`);
    if (!when || !avoid || !example) errors.push(`${at} ${kind}: when, avoid and example are required`);
    let inputs = strList(k.inputs); let outputs = strList(k.outputs); let exits: string[] | undefined;
    if (inputs === null || outputs === null) { errors.push(`${at} ${kind}: inputs / outputs must be string lists`); inputs = []; outputs = []; }
    if (source === 'core' && !HARNESS_CORE_KINDS.some((c) => c === kind)) errors.push(`${at} ${kind}: not a registered core kind`);
    if (source === 'kit' && !BUILTIN_KIT_KINDS.some((c) => c.kind === kind)) errors.push(`${at} ${kind}: not a registered kit kind`);
    if (source === 'unit') {
      if (inputs.length || outputs.length) errors.push(`${at} ${kind}: a unit's envelope comes from its unit file — do not copy inputs / outputs here`);
      try {
        const header = resolveGraphUnit(kind, path).template.unit;
        if (!header) errors.push(`${at} ${kind}: the unit has no unit: contract`);
        else { inputs = [...header.inputs]; outputs = [...header.outputs]; exits = [...header.exits]; }
      } catch (e) { errors.push(`${at} ${kind}: unit call does not resolve — ${e instanceof Error ? e.message : String(e)}`); }
    }
    if (source && SOURCES.has(source) && group && when && avoid && example)
      kinds.push({ kind, source: source as CatalogSource, group, when, avoid, inputs, outputs, ...(exits ? { exits } : {}), example });
  }
  for (const core of HARNESS_CORE_KINDS) if (!seen.has(core)) errors.push(`core kind ${core} has no catalog row`);
  for (const kit of BUILTIN_KIT_KINDS) if (!seen.has(kit.kind)) errors.push(`kit kind ${kit.kind} has no catalog row`);
  let verbs: NodeKindCatalog['verbs'] = [];
  const verbsPath = str(raw.verbs_catalog);
  if (verbsPath) {
    const loaded = loadVerbCatalog(join(repoRoot, verbsPath));
    if (!loaded.catalog) errors.push(...loaded.errors.map((e) => `verbs_catalog: ${e}`));
    else verbs = loaded.catalog.verbs.map((v) => ({ verb: v.verb, call: v.call, aliases: [...v.aliases] }));
  }
  if (errors.length) return { catalog: null, errors };
  return { catalog: { path, version: version!, briefMaxLines: briefMaxLines!, groups, kinds, verbs }, errors };
}

export function loadNodeKindCatalog(path: string = defaultNodeKindCatalogPath()): { catalog: NodeKindCatalog | null; errors: string[] } {
  if (!existsSync(path)) return { catalog: null, errors: [`${path}: missing`] };
  const repoRoot = join(dirname(path), '..', '..');
  let text = readFileSync(path, 'utf8');
  try {
    const raw: unknown = parseYaml(text);
    if (isObj(raw) && raw.kind_modules !== undefined) {
      if (!Array.isArray(raw.kind_modules) || !raw.kind_modules.length || raw.kind_modules.some((m: unknown) => typeof m !== 'string' || !/^[a-zA-Z0-9_-]+\.yaml$/.test(m)))
        throw new Error('kind_modules must be a nonempty list of local YAML filenames');
      if (raw.kinds !== undefined) throw new Error('kinds and kind_modules cannot be combined');
      const kinds: unknown[] = [];
      for (const module of raw.kind_modules as string[]) {
        const fragment: unknown = parseYaml(readFileSync(join(dirname(path), module), 'utf8'));
        if (!isObj(fragment) || !Array.isArray(fragment.kinds) || Object.keys(fragment).some((key) => key !== 'kinds'))
          throw new Error(`${module}: expected only a kinds list`);
        kinds.push(...fragment.kinds);
      }
      delete raw.kind_modules;
      raw.kinds = kinds;
      text = stringifyYaml(raw);
    }
  } catch (e) {
    return { catalog: null, errors: [`${path}: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const out = parseNodeKindCatalog(text, path, repoRoot);
  if (!out.catalog) debug.log('graph.kinds', 'catalog-refused', { path, errors: out.errors.slice(0, 10) });
  return out;
}

let cached: { catalog: NodeKindCatalog | null; errors: string[] } | undefined;
let cachedGroups: { path: string; groups: ReadonlyMap<string, string> } | null | undefined;
/** The shipped catalog, read once per process. */
export function shippedNodeKindCatalog(): { catalog: NodeKindCatalog | null; errors: string[] } {
  cached ??= loadNodeKindCatalog();
  return cached;
}

/** Lightweight kind→group map for runner KPI accounting; avoids resolving every unit graph and verb catalog at run startup. */
export function shippedNodeKindGroups(path: string = defaultNodeKindCatalogPath()): { path: string; groups: ReadonlyMap<string, string> } | null {
  const defaultPath = defaultNodeKindCatalogPath();
  if (path === defaultPath && cached?.catalog) {
    const groups = new Map<string, string>();
    for (const row of cached.catalog.kinds) if (row.source !== 'pattern') groups.set(row.kind, row.group);
    return { path: cached.catalog.path, groups };
  }
  if (path === defaultPath && cachedGroups !== undefined) return cachedGroups;
  try {
    if (!existsSync(path)) return null;
    const raw: unknown = parseYaml(readFileSync(path, 'utf8'));
    if (!isObj(raw)) return null;
    const rawKinds: unknown[] = Array.isArray(raw.kinds) ? [...raw.kinds] : [];
    if (raw.kind_modules !== undefined) {
      if (!Array.isArray(raw.kind_modules) || !raw.kind_modules.length || raw.kind_modules.some((m: unknown) => typeof m !== 'string' || !/^[a-zA-Z0-9_-]+\.yaml$/.test(m))) return null;
      for (const module of raw.kind_modules as string[]) {
        const fragment: unknown = parseYaml(readFileSync(join(dirname(path), module), 'utf8'));
        if (!isObj(fragment) || !Array.isArray(fragment.kinds)) return null;
        rawKinds.push(...fragment.kinds);
      }
    }
    const groups = new Map<string, string>();
    for (const k of rawKinds) {
      if (!isObj(k)) continue;
      const kind = str(k.kind); const source = str(k.source); const group = str(k.group);
      if (kind && group && source !== 'pattern') groups.set(kind, group);
    }
    const out = { path, groups };
    if (path === defaultPath) cachedGroups = out;
    return out;
  } catch {
    if (path === defaultPath) cachedGroups = null;
    return null;
  }
}

/** Full human rendering for `eln graph kinds` (one block per group). */
export function renderNodeKindCatalog(catalog: NodeKindCatalog): string[] {
  const out: string[] = [];
  for (const g of catalog.groups) {
    const rows = catalog.kinds.filter((k) => k.group === g.id);
    if (!rows.length) continue;
    out.push(`■ ${g.label}`);
    for (const k of rows) {
      out.push(`  ${k.kind} [${k.source}] — ${k.when}`);
      out.push(`    avoid: ${k.avoid}`);
      out.push(`    in: ${k.inputs.join(', ') || '-'} · out: ${k.outputs.join(', ') || '-'}${k.exits?.length ? ` · exits: ${k.exits.join(', ')}` : ''}`);
      out.push(`    e.g. ${k.example}`);
    }
  }
  if (catalog.verbs.length) {
    out.push('■ verbs — call as kind: subgraph · call: <unit>');
    for (const v of catalog.verbs) out.push(`  ${v.verb} → ${v.call}${v.aliases.length ? ` (aliases: ${v.aliases.join(', ')})` : ''}`);
  }
  return out;
}

/** Short form injected into authoring context (graph wizard · Elan planning): one line per kind, grouped, capped by
 *  brief_max_lines. Empty when the catalog is refused — the caller keeps its bare name list. */
export function nodeKindBrief(catalog: NodeKindCatalog | null = shippedNodeKindCatalog().catalog): string {
  if (!catalog) return '';
  const lines = ['Node kinds — use each for its job: LLM only for judgment-free generation · decision for choices · code for deterministic work · gate for checks · hitl only where a person must decide.'];
  for (const g of catalog.groups) {
    const rows = catalog.kinds.filter((k) => k.group === g.id);
    if (!rows.length) continue;
    lines.push(`[${g.id}] ${rows.map((k) => `${k.kind}: ${k.when}`).join(' | ')}`);
  }
  if (catalog.verbs.length) lines.push(`[verbs] kind: subgraph · call: ${catalog.verbs.map((v) => v.call).join(', ')}`);
  return lines.slice(0, catalog.briefMaxLines).join('\n');
}
