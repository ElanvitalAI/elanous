// kit/elan-organ/boundary — organ.yaml `boundary:` (WEAVE-ORGAN-NODE · 내부 문서 `WEAVE-DYNAMIC-ELAN` §3c): the contract a weave
// node `kind: subgraph · call: organ:<id>@^1` calls the organ through. Optional block — an organ without it cannot be called from a
// weave (the unit resolver refuses at load, E2). Inputs say where the organ's units come from in the caller's unit input, outputs
// name the package handed back (aggregate@1), exits map the organ's dissolve memory (unitsDone · unitsLeft) to the node's exits.
//
// The exit rules are a closed vocabulary (no eval): `<count> <op> <int>` joined by `&&` · count = unitsLeft | unitsDone ·
// op = == != > >= < <=. Rules are tried in the declared order; the first that holds is the exit. None holds = `failed`.
import { parse as parseYaml } from 'yaml';
import type { OrganMemoryNote } from './tick.js';

export const ORGAN_BOUNDARY_EXITS = ['done', 'needs-human', 'failed'] as const;
export type OrganBoundaryExit = typeof ORGAN_BOUNDARY_EXITS[number];

export interface OrganBoundaryRule { readonly count: 'unitsLeft' | 'unitsDone'; readonly op: '==' | '!=' | '>' | '>=' | '<' | '<='; readonly value: number }

export interface OrganBoundary {
  /** `$input.<path>` into the caller's unit input (context first, then the input itself) — a list of units (strings or maps). */
  readonly unitsFrom: string;
  /** `$item.<field>` on one unit → the member role that takes it · absent = the organ's first task member. */
  readonly roleBy: string | null;
  /** The package handed back to the weave (aggregate@1). */
  readonly package: string;
  /** exit → its rule (conjunction), in declared order. */
  readonly exits: ReadonlyArray<{ readonly exit: OrganBoundaryExit; readonly when: readonly OrganBoundaryRule[] }>;
  readonly kpis: readonly string[];
  readonly slots: readonly string[];
}

const RULE_RE = /^(unitsLeft|unitsDone)\s*(==|!=|>=|<=|>|<)\s*(\d+)$/u;
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim()) : []);

/** Parse the `boundary:` block (raw YAML value). Errors are pushed with a `boundary.` path; null = absent or refused. */
export function parseOrganBoundary(raw: unknown, errors: string[]): OrganBoundary | null {
  if (raw === undefined || raw === null) return null;
  if (!isMap(raw)) { errors.push('boundary: must be a map (inputs · outputs · exits)'); return null; }
  const before = errors.length;
  const inputs = isMap(raw.inputs) ? raw.inputs : {};
  const unitsFrom = typeof inputs.units_from === 'string' ? inputs.units_from.trim() : '';
  if (!/^\$input(\.[A-Za-z0-9_-]+)+$/u.test(unitsFrom)) errors.push('boundary.inputs.units_from: required `$input.<path>` (the list of units in the caller input)');
  const roleBy = typeof inputs.role_by === 'string' ? inputs.role_by.trim() : null;
  if (roleBy !== null && !/^\$item\.[A-Za-z0-9_-]+$/u.test(roleBy)) errors.push('boundary.inputs.role_by: `$item.<field>` or absent');
  const outputs = isMap(raw.outputs) ? raw.outputs : {};
  const pkg = typeof outputs.package === 'string' ? outputs.package.trim() : '';
  if (pkg !== 'aggregate@1') errors.push('boundary.outputs.package: aggregate@1 (the captain package is the only output a weave receives)');
  const exitsRaw = isMap(raw.exits) ? raw.exits : null;
  const exits: Array<{ exit: OrganBoundaryExit; when: OrganBoundaryRule[] }> = [];
  if (!exitsRaw) errors.push(`boundary.exits: required map of ${ORGAN_BOUNDARY_EXITS.join(' · ')}`);
  for (const [exit, rule] of Object.entries(exitsRaw ?? {})) {
    if (!(ORGAN_BOUNDARY_EXITS as readonly string[]).includes(exit)) { errors.push(`boundary.exits.${exit}: unknown exit (${ORGAN_BOUNDARY_EXITS.join(' · ')})`); continue; }
    if (typeof rule !== 'string' || !rule.trim()) { errors.push(`boundary.exits.${exit}: a rule like "unitsLeft == 0"`); continue; }
    const when: OrganBoundaryRule[] = [];
    for (const part of rule.split('&&').map(p => p.trim())) {
      const m = RULE_RE.exec(part);
      if (!m) { errors.push(`boundary.exits.${exit}: «${part}» is not <unitsLeft|unitsDone> <op> <int>`); continue; }
      when.push({ count: m[1] as OrganBoundaryRule['count'], op: m[2] as OrganBoundaryRule['op'], value: Number(m[3]) });
    }
    exits.push({ exit: exit as OrganBoundaryExit, when });
  }
  for (const need of ORGAN_BOUNDARY_EXITS) if (exitsRaw && !Object.hasOwn(exitsRaw, need)) errors.push(`boundary.exits.${need}: required`);
  if (errors.length > before) return null;
  return { unitsFrom, roleBy, package: pkg, exits, kpis: words(raw.kpis), slots: words(raw.slots) };
}

function holds(rule: OrganBoundaryRule, counts: { unitsLeft: number; unitsDone: number }): boolean {
  const n = counts[rule.count];
  switch (rule.op) {
    case '==': return n === rule.value;
    case '!=': return n !== rule.value;
    case '>': return n > rule.value;
    case '>=': return n >= rule.value;
    case '<': return n < rule.value;
    case '<=': return n <= rule.value;
  }
}

/** The `boundary:` block of an organ.yaml text (kept beside OrganSpec, not in it — the organ engine never reads it). */
export function organBoundaryOf(organYamlText: string): { boundary: OrganBoundary | null; errors: string[] } {
  const errors: string[] = [];
  let doc: unknown;
  try { doc = parseYaml(organYamlText); } catch (e) { return { boundary: null, errors: [`yaml: ${(e as Error).message.split('\n')[0]}`] }; }
  const raw = doc && typeof doc === 'object' && !Array.isArray(doc) ? (doc as Record<string, unknown>).boundary : undefined;
  return { boundary: parseOrganBoundary(raw, errors), errors };
}

/** The weave exit of one dissolved organ — no note (the organ did not dissolve inside its budget) is `failed`. */
export function organBoundaryExit(boundary: OrganBoundary, note: Pick<OrganMemoryNote, 'unitsDone' | 'unitsLeft'> | null): OrganBoundaryExit {
  if (!note) return 'failed';
  const counts = { unitsLeft: note.unitsLeft.length, unitsDone: note.unitsDone.length };
  return boundary.exits.find(e => e.when.every(r => holds(r, counts)))?.exit ?? 'failed';
}

/** Resolve `$input.<path>` against the caller's unit input: `context.<path>` first, then `<path>` on the input itself. */
export function boundaryUnitsValue(unitsFrom: string, input: unknown): unknown {
  const path = unitsFrom.slice('$input.'.length).split('.');
  const walk = (root: unknown): unknown => {
    let v = root;
    for (const key of path) {
      if (!isMap(v) || key === '__proto__' || key === 'constructor' || key === 'prototype' || !Object.hasOwn(v, key)) return undefined;
      v = v[key];
    }
    return v;
  };
  const ctx = isMap(input) ? input.context : undefined;
  return walk(ctx) ?? walk(input);
}
