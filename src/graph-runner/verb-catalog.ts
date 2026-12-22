// HARNESS-TO-GRAPH-COMPLETE slice 1 — the seven verbs as one interface (graphs/units/verbs/verbs.yaml).
// Elan organs, work compositions and the harness graph name a verb; this module turns the name (or an alias such as
// «collect») into the unit call and its envelope. The envelope itself is read from each unit file's `unit:` block —
// the catalog never copies it — and every envelope field must have a declared value type.
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { resolveGraphUnit, type ResolvedGraphUnit } from '../self-implement/graph-unit-resolver.js';

export type VerbFieldType = 'string' | 'object' | 'array' | 'number' | 'boolean' | 'any';
const FIELD_TYPES: ReadonlySet<string> = new Set(['string', 'object', 'array', 'number', 'boolean', 'any']);

export interface VerbEnvelope {
  readonly call: string;
  readonly path: string;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly exits: readonly string[];
}

export interface VerbEntry extends VerbEnvelope {
  readonly subagentTools?: readonly string[];
  readonly verb: string;
  readonly aliases: readonly string[];
  readonly variants: readonly VerbEnvelope[];
}

export interface VerbCatalog {
  readonly path: string;
  readonly version: number;
  readonly fieldTypes: Readonly<Record<string, VerbFieldType>>;
  readonly verbs: readonly VerbEntry[];
}

const NAME = /^[a-z][a-z0-9-]{0,40}$/u;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strList = (v: unknown): string[] | null =>
  v === undefined ? [] : Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]).map((x) => x.trim()) : null;

export function defaultVerbCatalogPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'graphs', 'units', 'verbs', 'verbs.yaml');
}

function envelopeOf(call: string, catalogPath: string, fieldTypes: Record<string, VerbFieldType>, at: string, errors: string[]): VerbEnvelope | null {
  let unit: ResolvedGraphUnit;
  try { unit = resolveGraphUnit(call, catalogPath); } catch (e) {
    errors.push(`${at}: ${call} does not resolve — ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  const header = unit.template.unit;
  if (!header) { errors.push(`${at}: ${call} has no unit: contract`); return null; }
  for (const field of [...header.inputs, ...header.outputs]) {
    if (!Object.hasOwn(fieldTypes, field)) errors.push(`${at}: ${call} envelope field «${field}» has no type in field_types`);
  }
  return { call, path: unit.path, inputs: [...header.inputs], outputs: [...header.outputs], exits: [...header.exits] };
}

/** Load and check the verb catalog. Errors are listed, never guessed around (catalog = null when any). */
export function loadVerbCatalog(path: string = defaultVerbCatalogPath()): { catalog: VerbCatalog | null; errors: string[] } {
  const errors: string[] = [];
  let doc: unknown;
  try { doc = parseYaml(readFileSync(path, 'utf8')); } catch (e) {
    return { catalog: null, errors: [`verb catalog unreadable: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (!isObj(doc)) return { catalog: null, errors: ['verb catalog: not a mapping'] };
  if (doc.version !== 1) errors.push('verb catalog: version: 1 is required');
  const fieldTypes: Record<string, VerbFieldType> = {};
  if (!isObj(doc.field_types)) errors.push('verb catalog: field_types mapping is required');
  else for (const [k, v] of Object.entries(doc.field_types)) {
    if (typeof v !== 'string' || !FIELD_TYPES.has(v)) errors.push(`field_types.${k}: one of ${[...FIELD_TYPES].join(' · ')}`);
    else fieldTypes[k] = v as VerbFieldType;
  }
  const rows = Array.isArray(doc.verbs) ? doc.verbs : [];
  if (!rows.length) errors.push('verb catalog: verbs list is required');
  const names = new Set<string>();
  const verbs: VerbEntry[] = [];
  rows.forEach((raw, i) => {
    const r = isObj(raw) ? raw : {};
    const verb = typeof r.verb === 'string' ? r.verb.trim() : '';
    const at = `verbs[${i}]${verb ? ` ${verb}` : ''}`;
    if (!NAME.test(verb)) { errors.push(`${at}: verb name is required`); return; }
    const subagentTools = strList(r.subagent_tools);
    if (!subagentTools || subagentTools.some(t => !/^[A-Za-z][A-Za-z0-9_]*$/.test(t))) errors.push(`${at}: invalid subagent_tools`);
    const aliases = strList(r.aliases);
    const variantCalls = strList(r.variants);
    if (!aliases) errors.push(`${at}: aliases must be a list of names`);
    if (!variantCalls) errors.push(`${at}: variants must be a list of unit calls`);
    for (const name of [verb, ...(aliases ?? [])]) {
      if (!NAME.test(name)) errors.push(`${at}: «${name}» is not a verb name`);
      else if (names.has(name)) errors.push(`${at}: «${name}» names two verbs`);
      names.add(name);
    }
    if (typeof r.call !== 'string' || !/^[a-z][a-z0-9-]*@\^?\d+$/u.test(r.call)) { errors.push(`${at}: call must be <graph_id>@<version>`); return; }
    const main = envelopeOf(r.call, path, fieldTypes, at, errors);
    const variants = (variantCalls ?? []).map((call) => envelopeOf(call, path, fieldTypes, `${at} variant`, errors));
    if (main && variants.every((v): v is VerbEnvelope => v !== null)) verbs.push({ verb, subagentTools: subagentTools ?? [], aliases: aliases ?? [], ...main, variants });
  });
  if (errors.length) return { catalog: null, errors };
  return { catalog: { path, version: 1, fieldTypes, verbs }, errors };
}

let cached: { path: string; result: ReturnType<typeof loadVerbCatalog> } | undefined;
/** The shipped catalog, loaded once per process (unit files are read-only at runtime). */
export function shippedVerbCatalog(): ReturnType<typeof loadVerbCatalog> {
  const path = defaultVerbCatalogPath();
  if (cached?.path !== path) cached = { path, result: loadVerbCatalog(path) };
  return cached.result;
}

/** A verb name or alias → its entry (null = not one of the catalog's verbs). */
export function resolveVerb(catalog: VerbCatalog, name: string): VerbEntry | null {
  const n = name.trim().toLowerCase();
  return catalog.verbs.find((v) => v.verb === n || v.aliases.includes(n)) ?? null;
}

/**
 * CHILD-HARNESS-VERB-UNITS — the unit a verb runs ALONE (a hand tab · a child-harness body): its own unit, except `make`, whose
 * generic unit needs an injected maker — standalone it runs the shipped document variant (verb-make-doc@1). Code making
 * (make-code@1) is never a standalone verb: it rides the code runtime. null = not one of the catalog's verbs.
 */
export function standaloneVerbUnit(catalog: VerbCatalog, name: string): (VerbEnvelope & { readonly verb: string }) | null {
  const entry = resolveVerb(catalog, name);
  if (!entry) return null;
  const unit = entry.verb === 'make' ? entry.variants.find((v) => v.call === 'verb-make-doc@1') : entry;
  return unit ? { ...unit, verb: entry.verb } : null;
}

/** The unit calls the catalog knows (main ⊕ variants) — what an organ workflow may `call:`. */
export function verbUnitCalls(catalog: VerbCatalog): string[] {
  return catalog.verbs.flatMap((v) => [v.call, ...v.variants.map((x) => x.call)]);
}

function typeOk(type: VerbFieldType, value: unknown): boolean {
  switch (type) {
    case 'any': return true;
    case 'object': return isObj(value);
    case 'array': return Array.isArray(value);
    default: return typeof value === type;
  }
}

/** Check one side of a verb call against the declared envelope and field types. Returns problems (empty = ok). */
export function checkVerbPayload(catalog: VerbCatalog, verbOrAlias: string, side: 'inputs' | 'outputs', payload: unknown): string[] {
  const entry = resolveVerb(catalog, verbOrAlias);
  if (!entry) return [`«${verbOrAlias}» is not one of the verbs (${catalog.verbs.map((v) => v.verb).join(' · ')})`];
  if (!isObj(payload)) return [`${entry.verb} ${side}: payload must be an object`];
  const problems: string[] = [];
  const declared = entry[side];
  for (const field of declared) {
    if (!Object.hasOwn(payload, field)) { problems.push(`${entry.verb} ${side}: «${field}» missing`); continue; }
    const type = catalog.fieldTypes[field]!;
    if (!typeOk(type, payload[field])) problems.push(`${entry.verb} ${side}: «${field}» must be ${type}`);
  }
  for (const field of Object.keys(payload)) {
    if (!declared.includes(field)) problems.push(`${entry.verb} ${side}: «${field}» is not in the envelope (${declared.join(' · ')})`);
  }
  return problems;
}
