// LLM-CONFIG-DRIFT — per-host config keys that duplicate the llm-accounts pack (graphs/policies/llm-config-drift.yaml).
// S: 12-10 a hand patch from an exhaustion (codex default threshold 1 % · order without default · rotation off) outlived the
//    codex window reset on msb1 · minih · aws2 — the pack said L0, hands reading the config keys stayed off the account.
// C: the config was a second writer of the account policy, with no expiry and nobody comparing it with the pack.
// Q: how does every host see and converge that drift, and where does an emergency patch go?
// A: `configDrift` (pure) lists the legacy keys present while the pack is usable · `eln policy drift [--converge]` prints
//    `drift=<key>` lines and removes them through `eln config unset` (backup ⊕ config audit) with one ledger line each ·
//    the guardian baseline item `llm-config-drift` runs it on every federation host (sense count drift= · fix --converge).
//    An emergency patch is an override with an expiry (`eln policy override set … --until | --until-event reset:…`).
//    Faces: observe = `eln policy drift` · ledger `<state>/resource-facts/llm-config-drift.jsonl` / judge = the YAML key list ⊕
//    «pack usable» / heal = converge (fail → the baseline's card to its decider) · a write warns (`eln config set`).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface DriftPolicy { readonly legacyKeys: readonly string[]; readonly emergencyDoor: string }
export interface DriftRow { readonly key: string; readonly value: unknown }

export const driftPolicyPath = (repo = resolve(import.meta.dir, '../../..')): string => join(repo, 'graphs', 'policies', 'llm-config-drift.yaml');

/** The YAML (lint: version 1 · legacy_keys = non-empty list of `llm.` paths). Throws with why on a bad file. */
export function loadDriftPolicy(path = driftPolicyPath()): DriftPolicy {
  const raw = parse(readFileSync(path, 'utf8')) as { version?: unknown; legacy_keys?: unknown; emergency_door?: unknown };
  if (raw?.version !== 1) throw new Error(`${path}: version must be 1`);
  const keys = raw.legacy_keys;
  if (!Array.isArray(keys) || !keys.length || !keys.every(k => typeof k === 'string' && /^llm\.[A-Za-z0-9_.]+$/u.test(k))) throw new Error(`${path}: legacy_keys must be a list of llm.<path>`);
  return { legacyKeys: keys as string[], emergencyDoor: typeof raw.emergency_door === 'string' ? raw.emergency_door : 'eln policy override set' };
}

export function getPath(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const part of path.split('.')) { if (!cur || typeof cur !== 'object') return undefined; cur = (cur as Record<string, unknown>)[part]; }
  return cur;
}

/** Pure: the legacy keys present in this config — drift only while the pack is usable (no pack = they ARE the policy). */
export function configDrift(config: unknown, packUsable: boolean, pol: DriftPolicy): DriftRow[] {
  if (!packUsable) return [];
  return pol.legacyKeys.map(key => ({ key, value: getPath(config, key) })).filter(r => r.value !== undefined);
}

/** Does a `config set <path> <value>` write a legacy key — the key itself, inside it, or a parent object whose value carries
 *  one (`config set llm '{"codexAccountRotation":false}'`)? */
export function isLegacyKey(path: string, pol: DriftPolicy, value?: unknown): boolean {
  return pol.legacyKeys.some(k => {
    if (path === k || path.startsWith(`${k}.`)) return true;
    if (!k.startsWith(`${path}.`)) return false;
    return value !== undefined && getPath(value, k.slice(path.length + 1)) !== undefined;
  });
}

/** Remove a dotted path from a config object (and its `raw` mirror) — the same shape `eln config unset` edits. */
export function unsetPath(root: Record<string, unknown>, path: string): void {
  const parts = path.split('.');
  const del = (t: unknown): void => {
    let cur: unknown = t;
    for (const part of parts.slice(0, -1)) { if (!cur || typeof cur !== 'object') return; cur = (cur as Record<string, unknown>)[part]; }
    if (cur && typeof cur === 'object') delete (cur as Record<string, unknown>)[parts[parts.length - 1]!];
  };
  del(root);
  const raw = (root as { raw?: unknown }).raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) del(raw);
}

export const driftLedgerPath = (stateRoot: string): string => join(stateRoot, 'resource-facts', 'llm-config-drift.jsonl');
/** Test seam (failure injection only · the sim universe): ELANOUS_TEST_DRIFT_LEDGER_FAIL_AFTER=<n> fails every ledger write of a
 *  converge after the n-th · ELANOUS_TEST_DRIFT_SAVE_FAIL=1 fails the config save (see policy-cli drift). */
export const testSeam = (name: 'ELANOUS_TEST_DRIFT_LEDGER_FAIL_AFTER' | 'ELANOUS_TEST_DRIFT_SAVE_FAIL'): string | undefined => process.env[name]?.trim() || undefined;
export function appendDriftLedger(stateRoot: string, row: Record<string, unknown>): void {
  const p = driftLedgerPath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(row)}\n`);
}
