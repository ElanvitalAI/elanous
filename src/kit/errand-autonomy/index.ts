import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';

export type ErrandVerdict = 'proceed' | 'card' | 'ask-first';
export type ErrandDial = 'ask' | 'normal' | 'trust';
export interface ErrandPolicy {
  defaultDial: ErrandDial;
  dials: Record<ErrandDial, { label: string; reversible: ErrandVerdict; irreversible: ErrandVerdict }>;
  irreversibleActionKinds: readonly string[];
  irreversibleOverride: ErrandVerdict;
}
export const ERRAND_POLICY_PATH = new URL('../../../graphs/policies/errand-autonomy.yaml', import.meta.url);
const DIALS = ['ask', 'normal', 'trust'] as const;
const VERDICTS = ['proceed', 'card', 'ask-first'] as const;
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected map');
  return value as Record<string, unknown>;
};
const verdict = (value: unknown): ErrandVerdict => {
  if (!VERDICTS.includes(value as ErrandVerdict)) throw new Error('invalid verdict');
  return value as ErrandVerdict;
};
export function parseErrandPolicy(source: string): ErrandPolicy {
  const raw = record(parse(source));
  if (raw.version !== 1 || !DIALS.includes(raw.default_dial as ErrandDial)) throw new Error('invalid version or default dial');
  const rows = record(raw.dials);
  if (Object.keys(rows).length !== DIALS.length) throw new Error('exactly three dials required');
  const dials = {} as ErrandPolicy['dials'];
  for (const dial of DIALS) {
    const row = record(rows[dial]);
    if (typeof row.label !== 'string' || !row.label.trim()) throw new Error(`missing ${dial} label`);
    dials[dial] = { label: row.label, reversible: verdict(row.reversible), irreversible: verdict(row.irreversible) };
  }
  if (!Array.isArray(raw.irreversible_action_kinds) || raw.irreversible_action_kinds.length !== 4 ||
    !raw.irreversible_action_kinds.every((kind) => typeof kind === 'string' && kind.trim())) throw new Error('invalid irreversible kinds');
  return { defaultDial: raw.default_dial as ErrandDial, dials,
    irreversibleActionKinds: raw.irreversible_action_kinds as string[], irreversibleOverride: verdict(raw.irreversible_override) };
}
export function loadErrandPolicy(read: () => string = () => readFileSync(ERRAND_POLICY_PATH, 'utf8')): ErrandPolicy | null {
  try { return parseErrandPolicy(read()); }
  catch (error) {
    debug.log('errand-autonomy', 'policy-failed', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return null;
  }
}
export interface ErrandAction { dial?: string; actionKind: string; reversible: boolean }
/** Pure decision over the supplied policy; the default reader fails closed on a missing or corrupt file. */
export function gateErrandAction(action: ErrandAction, policy: ErrandPolicy | null = loadErrandPolicy()): ErrandVerdict {
  const dial = action.dial ?? policy?.defaultDial ?? 'ask';
  const kind = action.actionKind;
  return !policy || !DIALS.includes(dial as ErrandDial) ? 'ask-first'
    : policy.irreversibleActionKinds.includes(kind) || (!action.reversible && (kind === 'submit' || kind === 'other')) ? policy.irreversibleOverride
      : policy.dials[dial as ErrandDial][action.reversible ? 'reversible' : 'irreversible'];
}
