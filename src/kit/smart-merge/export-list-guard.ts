import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, parseDocument } from 'yaml';

export interface ExportListPolicy { path: string; blockKey: string; allowKey: string }

/** Read the policy at the same installed location as the rest of smart-merge. */
export function exportListPolicies(): ExportListPolicy[] {
  try {
    const entries = parseYaml(readFileSync(join(import.meta.dir, 'policy.yaml'), 'utf8'))?.export_lists;
    if (!Array.isArray(entries)) return [];
    return entries.filter(x => x && typeof x.path === 'string' && typeof x.block_key === 'string' && typeof x.allow_key === 'string')
      .map(x => ({ path: x.path as string, blockKey: x.block_key as string, allowKey: x.allow_key as string }));
  } catch { return []; }
}

type Lists = { block: Set<string>; allow: Set<string> };
function lists(text: string, policy: ExportListPolicy): Lists | null {
  try {
    const doc = parseDocument(text, { uniqueKeys: true });
    if (doc.errors.length) return null;
    const root = doc.toJS();
    if (!root || typeof root !== 'object' || Array.isArray(root)) return null;
    const array = (key: string): Set<string> | null => {
      const v = root[key];
      if (v === undefined || v === null) return new Set();
      if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) return null;
      return new Set(v);
    };
    const block = array(policy.blockKey), allow = array(policy.allowKey);
    return block && allow ? { block, allow } : null;
  } catch { return null; }
}

/** Compare values, not formatting. Missing and reintroduced items are suitable for a bounded refusal card. */
export function guardExportList(base: string, pr: string, main: string, result: string, policy: ExportListPolicy): { ok: boolean; missing: string[]; removedBlock: boolean } {
  const [b, p, m, r] = [base, pr, main, result].map(t => lists(t, policy));
  if (!b || !p || !m || !r) return { ok: false, missing: ['Unable to parse export list'], removedBlock: true };
  const missing = [...new Set([...m.block, ...[...p.block].filter(x => !b.block.has(x))])].filter(x => !r.block.has(x));
  const restored = [...b.allow].filter(x => (!p.allow.has(x) || !m.allow.has(x)) && r.allow.has(x));
  return { ok: missing.length === 0 && restored.length === 0, missing: [...missing, ...restored.map(x => `${policy.allowKey}: ${x} (removed)`)], removedBlock: [...b.block].some(x => !p.block.has(x)) };
}
