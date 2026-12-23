// Read a numeric JSON predicate beneath the instance root; unreadable or malformed facts are unknown.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { holds, parsePredicate, type ProbeRead } from './verify.js';

export function fileProbe(root: string): ProbeRead {
  return probe => {
    if (probe.kind !== 'file') return null;
    const split = probe.arg.indexOf('#');
    if (split <= 0) return null;
    const path = probe.arg.slice(0, split);
    const predicate = parsePredicate(probe.arg.slice(split + 1));
    if (!predicate || isAbsolute(path)) return null;
    try {
      const base = realpathSync(root);
      const file = realpathSync(resolve(base, path));
      const rel = relative(base, file);
      if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
      let value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      for (const part of predicate.kpi.split('.')) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return null;
        value = (value as Record<string, unknown>)[part];
      }
      return typeof value === 'number' && Number.isFinite(value) ? holds(predicate, () => value as number) : null;
    } catch { return null; }
  };
}
