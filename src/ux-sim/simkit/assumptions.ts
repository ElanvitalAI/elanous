// SimKit common layer · `simkit-assumptions@1` (apiVersion `elanous.dev/simkit-assumptions/v1`) — the named assumption sets
// that go INTO a simulation: seed · fake clock · trigger · boundary stubs · flaky boundaries · LLM mode · grid · budget · vars.
// Owned by Weave Play (WEAVE-PLAY-ASSUMPTIONS · BOUNDARY.md); Elan Sim reads the same shape through these functions.
// `clock` absent = the caller's policy fixed time (reproducible) · `clock: now` only when written — the caller then keeps the
// real start time in its receipt so a replay uses that time.
// For a weave the doc is `<graph>.play.yaml` beside the graph — never part of the graph's version hash.
//
// 세 얼굴: 관측 = every rejection names its path (`sets[1].stubs.notify.delayMs`) / 판단 근거 = the shape below only — unknown
//          keys are refused, never ignored / 수복과 인계 = no stored doc → `emptyAssumptions` (one built-in set from the policy).
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { PlayAssumptionSet, PlayAssumptionsDoc, PlayStub } from '../../nexus/api/weave-play-wire.js';

export const SIMKIT_ASSUMPTIONS_API = 'elanous.dev/simkit-assumptions/v1' as const;
export type SimkitAssumptionsDoc = PlayAssumptionsDoc;
export type SimkitAssumptionSet = PlayAssumptionSet;

export type AssumptionsVerdict = { readonly ok: true; readonly doc: SimkitAssumptionsDoc } | { readonly ok: false; readonly errors: readonly string[] };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const DOC_KEYS = new Set(['apiVersion', 'graph', 'default', 'sets']);
const SET_KEYS = new Set(['name', 'seed', 'clock', 'trigger', 'stubs', 'failFirst', 'llm', 'grid', 'budgetUsd', 'vars']);
const STUB_KEYS = new Set(['ok', 'outcome', 'result', 'delayMs']);
const GRID_KEYS = new Set(['state', 'latencyMs', 'kind', 'preset']);
const GRID_STATES = new Set(['up', 'down', 'slow', 'reclaimed']);
/** Assumption sets are shared and stored in plain text: a value shaped like a credential is refused (a sim never needs one). */
const SECRET_SHAPES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bsk-[A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/, /\bAIza[0-9A-Za-z_-]{30,}/, /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
];
function secretPaths(value: unknown, path: string, out: string[]): void {
  if (typeof value === 'string') { if (SECRET_SHAPES.some(re => re.test(value))) out.push(`${path}: looks like a credential — assumption sets never hold secrets`); return; }
  if (Array.isArray(value)) { value.forEach((v, i) => secretPaths(v, `${path}[${i}]`, out)); return; }
  if (isRecord(value)) for (const [k, v] of Object.entries(value)) secretPaths(v, `${path}.${k}`, out);
}
const nonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function unknownKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>, path: string, errors: string[]): void {
  for (const key of Object.keys(value)) if (!allowed.has(key)) errors.push(`${path}.${key}: unknown key`);
}

function checkStub(value: unknown, path: string, errors: string[]): void {
  if (!isRecord(value)) { errors.push(`${path}: must be a map`); return; }
  unknownKeys(value, STUB_KEYS, path, errors);
  if (value.ok !== undefined && typeof value.ok !== 'boolean') errors.push(`${path}.ok: must be true or false`);
  if (value.outcome !== undefined && (typeof value.outcome !== 'string' || !value.outcome.trim())) errors.push(`${path}.outcome: must be a non-empty string`);
  if (value.delayMs !== undefined && !nonNegInt(value.delayMs)) errors.push(`${path}.delayMs: must be an integer ≥ 0`);
}

function checkSet(value: unknown, path: string, errors: string[]): void {
  if (!isRecord(value)) { errors.push(`${path}: must be a map`); return; }
  unknownKeys(value, SET_KEYS, path, errors);
  if (typeof value.name !== 'string' || !value.name.trim()) errors.push(`${path}.name: required`);
  if (value.seed !== undefined && !nonNegInt(value.seed)) errors.push(`${path}.seed: must be an integer ≥ 0`);
  if (value.clock !== undefined && value.clock !== 'now' && (typeof value.clock !== 'string' || !Number.isFinite(Date.parse(value.clock)))) errors.push(`${path}.clock: must be an ISO time or now`);
  if (value.trigger !== undefined && !isRecord(value.trigger)) errors.push(`${path}.trigger: must be a map`);
  if (value.stubs !== undefined) {
    if (!isRecord(value.stubs)) errors.push(`${path}.stubs: must be a map`);
    else for (const [key, stub] of Object.entries(value.stubs)) checkStub(stub, `${path}.stubs.${key}`, errors);
  }
  if (value.failFirst !== undefined) {
    if (!isRecord(value.failFirst)) errors.push(`${path}.failFirst: must be a map`);
    else for (const [key, n] of Object.entries(value.failFirst)) if (!nonNegInt(n)) errors.push(`${path}.failFirst.${key}: must be an integer ≥ 0`);
  }
  if (value.llm !== undefined && value.llm !== 'replay' && value.llm !== 'stub') errors.push(`${path}.llm: must be replay or stub (never live)`);
  if (value.grid !== undefined) {
    if (!isRecord(value.grid)) errors.push(`${path}.grid: must be a map`);
    else for (const [key, device] of Object.entries(value.grid)) {
      if (isRecord(device)) unknownKeys(device, GRID_KEYS, `${path}.grid.${key}`, errors);
      if (!isRecord(device) || !GRID_STATES.has(String(device.state))) errors.push(`${path}.grid.${key}.state: must be up, down, slow or reclaimed`);
      else {
        if (device.latencyMs !== undefined && !nonNegInt(device.latencyMs)) errors.push(`${path}.grid.${key}.latencyMs: must be an integer ≥ 0`);
        if (device.kind !== undefined && !['vm', 'pod', 'spot'].includes(String(device.kind))) errors.push(`${path}.grid.${key}.kind: must be vm, pod or spot`);
        if (device.preset !== undefined && (typeof device.preset !== 'string' || !device.preset.trim())) errors.push(`${path}.grid.${key}.preset: must be a non-empty string`);
      }
    }
  }
  if (value.budgetUsd !== undefined && !(typeof value.budgetUsd === 'number' && Number.isFinite(value.budgetUsd) && value.budgetUsd >= 0)) errors.push(`${path}.budgetUsd: must be a number ≥ 0`);
  if (value.vars !== undefined) {
    if (!isRecord(value.vars)) errors.push(`${path}.vars: must be a map`);
    else for (const [node, w] of Object.entries(value.vars)) if (!isRecord(w)) errors.push(`${path}.vars.${node}: must be a map of with: values`);
  }
}

/** Validate an already-parsed value (a PUT body or a YAML document). */
export function validateAssumptions(value: unknown): AssumptionsVerdict {
  const errors: string[] = [];
  if (!isRecord(value)) return { ok: false, errors: ['document: must be a map'] };
  unknownKeys(value, DOC_KEYS, 'document', errors);
  if (value.apiVersion !== SIMKIT_ASSUMPTIONS_API) errors.push(`apiVersion: must be ${SIMKIT_ASSUMPTIONS_API}`);
  if (typeof value.graph !== 'string' || !value.graph.trim()) errors.push('graph: required (the graph or scenario id the sets belong to)');
  if (!Array.isArray(value.sets)) errors.push('sets: must be a list');
  else {
    value.sets.forEach((set, i) => checkSet(set, `sets[${i}]`, errors));
    const names = value.sets.map(set => isRecord(set) ? set.name : undefined).filter((n): n is string => typeof n === 'string');
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) errors.push(`sets: duplicate set name ${dup}`);
    if (value.default !== undefined && (typeof value.default !== 'string' || !names.includes(value.default))) errors.push(`default: must name one of the sets (${names.join(', ') || 'none'})`);
  }
  secretPaths(value.sets, 'sets', errors);
  return errors.length ? { ok: false, errors } : { ok: true, doc: value as unknown as SimkitAssumptionsDoc };
}

/** Parse `<graph>.play.yaml` text (or any simkit-assumptions@1 YAML). Throws with every problem listed. */
export function parseAssumptions(text: string): SimkitAssumptionsDoc {
  let raw: unknown;
  try { raw = parseYaml(text); } catch (error) { throw new Error(`simkit-assumptions: invalid YAML — ${error instanceof Error ? error.message : String(error)}`); }
  const verdict = validateAssumptions(raw);
  if (!verdict.ok) throw new Error(`simkit-assumptions: ${verdict.errors.join('; ')}`);
  return verdict.doc;
}

export function stringifyAssumptions(doc: SimkitAssumptionsDoc): string {
  return stringifyYaml(doc);
}

/** The doc served when none is stored: one built-in set (its name comes from the caller's policy). */
export function emptyAssumptions(graph: string, builtinName: string): SimkitAssumptionsDoc {
  return { apiVersion: SIMKIT_ASSUMPTIONS_API, graph, default: builtinName, sets: [{ name: builtinName, llm: 'stub' }] };
}

/** Inline (unsaved panel edits) over stored: a set with the same name in `inline` replaces the stored one; `default` from
 *  inline wins. The stored doc is never mutated. */
export function mergeAssumptions(stored: SimkitAssumptionsDoc | undefined, inline: SimkitAssumptionsDoc | undefined): SimkitAssumptionsDoc | undefined {
  if (!stored) return inline;
  if (!inline) return stored;
  const byName = new Map<string, SimkitAssumptionSet>();
  for (const set of stored.sets) byName.set(set.name, set);
  for (const set of inline.sets) byName.set(set.name, set);
  const def = inline.default ?? stored.default;
  return { apiVersion: SIMKIT_ASSUMPTIONS_API, graph: inline.graph || stored.graph, ...(def ? { default: def } : {}), sets: [...byName.values()] };
}

/** Pick a set: the asked name → the doc default → the built-in set (`builtinName` · llm stub · nothing faked beyond echo).
 *  An asked name the doc does not hold is an error (never a silent fallback). */
export function pickSet(doc: SimkitAssumptionsDoc | undefined, name?: string, builtinName = '기본'): SimkitAssumptionSet {
  if (name !== undefined) {
    const hit = doc?.sets.find(set => set.name === name);
    if (hit) return hit;
    if (name === builtinName) return { name: builtinName, llm: 'stub' };
    throw new Error(`assumption set not found: ${name}`);
  }
  if (doc?.default) {
    const hit = doc.sets.find(set => set.name === doc.default);
    if (hit) return hit;
  }
  return doc?.sets.find(set => set.name === builtinName) ?? { name: builtinName, llm: 'stub' };
}

/** Stub lookup at the fake boundary: node id wins over contract id. */
export function stubFor(set: SimkitAssumptionSet, nodeId: string, contract?: string): PlayStub | undefined {
  return set.stubs?.[nodeId] ?? (contract ? set.stubs?.[contract] : undefined);
}
