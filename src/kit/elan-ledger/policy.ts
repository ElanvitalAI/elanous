// kit/elan-ledger/policy — the path policy and the numbers (graphs/policies/elan-ledger.yaml).
// One reader of the YAML; every other responsibility module takes the parsed policy, never the file.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const MIN_MS = 60_000; // not-policy: unit conversion
export { MIN_MS };
export const ELAN_LEDGER_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/elan-ledger.yaml');

// ── policy ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ElanLedgerPolicy {
  readonly paths: { readonly rx: Readonly<Record<string, string>>; readonly knob: string };
  /** noReader (TC-ELAN-ACTS-ON-MAIL): addresses with no body that reads this family's ledger — refused as an actor when a row is
   *  written and skipped in a succession chain (a legacy chain naming one stops before it · absent = none refused). */
  readonly rx: { readonly handoffDueMin: number; readonly successionTail: readonly string[]; readonly noReader?: readonly string[];
    /** RX-VERIFY-MACHINE-PROBE (B2): the probe kinds a `probe:<kind>:<arg>` verify may name (elan-ledger.yaml rx.probes) */
    readonly probes: readonly string[] };
  readonly knob: { readonly freezeAfterNoEffect: number; readonly freezeDoor: string; readonly freezeDueMin: number; readonly freezeTtlMin?: number };
  readonly unmeasured: { readonly door: string; readonly dueMin: number; readonly ownerless: string };
}
export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const need = <T>(v: T | undefined | null, f: string): T => { if (v === undefined || v === null || v === '') throw new Error(`elan-ledger.yaml ${f}: required`); return v; };
const num = (v: unknown, f: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`elan-ledger.yaml ${f}: number ≥ 0 required`); return v; };

export function parseElanLedgerPolicy(raw: unknown): ElanLedgerPolicy {
  if (!isObj(raw) || !isObj(raw.paths) || !isObj(raw.paths.rx) || !isObj(raw.rx) || !isObj(raw.knob) || !isObj(raw.unmeasured)) throw new Error('elan-ledger.yaml: paths.rx · rx · knob · unmeasured required');
  const rx = Object.fromEntries(Object.entries(raw.paths.rx).map(([k, v]) => [k, need(typeof v === 'string' ? v : null, `paths.rx.${k}`)]));
  need(rx.default, 'paths.rx.default');
  const tail = Array.isArray(raw.rx.succession_tail) ? raw.rx.succession_tail.map(String) : [];
  if (!tail.length) throw new Error('elan-ledger.yaml rx.succession_tail: at least one address');
  return {
    paths: { rx, knob: need(typeof raw.paths.knob === 'string' ? raw.paths.knob : null, 'paths.knob') },
    rx: { handoffDueMin: num(raw.rx.handoff_due_min, 'rx.handoff_due_min'), successionTail: tail,
      probes: (() => { const v = raw.rx.probes; if (!Array.isArray(v) || !v.length || !v.every(x => typeof x === 'string' && /^[a-z][a-z0-9-]*$/u.test(x))) throw new Error('elan-ledger.yaml rx.probes: a list of probe kinds required'); return v as string[]; })() },
    knob: { freezeAfterNoEffect: Math.max(1, num(raw.knob.freeze_after_no_effect, 'knob.freeze_after_no_effect')), freezeDoor: need(String(raw.knob.freeze_door ?? ''), 'knob.freeze_door'), freezeDueMin: num(raw.knob.freeze_due_min, 'knob.freeze_due_min'), ...(raw.knob.freeze_ttl_min === undefined || raw.knob.freeze_ttl_min === null ? {} : { freezeTtlMin: num(raw.knob.freeze_ttl_min, 'knob.freeze_ttl_min') }) },
    unmeasured: { door: need(String(raw.unmeasured.door ?? ''), 'unmeasured.door'), dueMin: num(raw.unmeasured.due_min, 'unmeasured.due_min'), ownerless: need(String(raw.unmeasured.ownerless ?? ''), 'unmeasured.ownerless') },
  };
}
export const loadElanLedgerPolicy = (path = ELAN_LEDGER_POLICY_PATH): ElanLedgerPolicy => parseElanLedgerPolicy(parseYaml(readFileSync(path, 'utf8')));

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'unknown';
const fill = (tpl: string, vars: Readonly<Record<string, string>>): string => tpl.replace(/\{(\w+)\}/gu, (_, k: string) => slug(need(vars[k], `path variable {${k}}`)));
/** The Rx file of a family (`organ` · `op` · `guardian` · `kpi-tree` · else `default`) under the state root. */
export const rxPath = (stateRoot: string, family: string, vars: Readonly<Record<string, string>>, p: ElanLedgerPolicy): string =>
  join(stateRoot, fill(p.paths.rx[family] ?? p.paths.rx.default!, vars));
export const knobPath = (stateRoot: string, elan: string, p: ElanLedgerPolicy): string => join(stateRoot, fill(p.paths.knob, { elan }));
