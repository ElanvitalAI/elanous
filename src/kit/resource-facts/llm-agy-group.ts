import { isObj, type LlmPackRaw } from './llm-pack-reader.js';
type Obj = Record<string, unknown>;
const strs = (v: unknown): string[] => Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];

/** The agy quota group a model bills (accounts.yaml agy.groups.<g>.models prefixes) — null = none. */
export function agyGroupOf(p: Pick<LlmPackRaw, 'accounts'>, model: string): string | null {
  const groups = isObj(p.accounts.agy) && isObj((p.accounts.agy as Obj).groups) ? (p.accounts.agy as Obj).groups as Obj : {};
  const m = model.toLowerCase();
  for (const [g, row] of Object.entries(groups)) if (isObj(row) && strs(row.models).some(pre => m.startsWith(pre.toLowerCase()))) return g;
  return null;
}
