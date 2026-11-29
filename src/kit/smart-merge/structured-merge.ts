/** Fail-closed structured file handling for smart merge. */
import { parseDocument } from 'yaml';
import { isDeepStrictEqual } from 'node:util';

export function structuredPath(path: string): boolean { return /\.(?:json|ya?ml)$/i.test(path); }
export function validStructured(path: string, text: string): boolean {
  if (!structuredPath(path)) return true;
  try {
    if (/\.json$/i.test(path)) JSON.parse(text);
    const doc = parseDocument(text, { uniqueKeys: true });
    if (doc.errors.length) return false;
    doc.toJS();
    return true;
  } catch { return false; }
}

const missing = Symbol('missing');
type Value = unknown | typeof missing;
function merge(base: Value, ours: Value, theirs: Value): Value {
  if (isDeepStrictEqual(ours, theirs)) return ours;
  if (isDeepStrictEqual(base, ours)) return theirs;
  if (isDeepStrictEqual(base, theirs)) return ours;
  if (Array.isArray(base) && Array.isArray(ours) && Array.isArray(theirs)) {
    const prefix = (a: unknown[]) => a.length >= base.length && base.every((v, i) => isDeepStrictEqual(v, a[i]));
    if (!prefix(ours) || !prefix(theirs)) throw Error('array conflict');
    const appended = [...base, ...theirs.slice(base.length)];
    for (const item of ours.slice(base.length)) if (!theirs.slice(base.length).some(x => isDeepStrictEqual(x, item))) appended.push(item);
    return appended;
  }
  const obj = (v: Value): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (obj(base) && obj(ours) && obj(theirs)) {
    const result: Record<string, unknown> = Object.create(null);
    for (const key of new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])) {
      const get = (o: Record<string, unknown>): Value => Object.hasOwn(o, key) ? o[key] : missing;
      const value = merge(get(base), get(ours), get(theirs));
      if (value !== missing) Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
    }
    return result;
  }
  throw Error('key conflict');
}
export function mergeJson(base: string, ours: string, theirs: string): string | null {
  try {
    if (![base, ours, theirs].every(text => validStructured('input.json', text))) return null;
    return JSON.stringify(merge(JSON.parse(base), JSON.parse(ours), JSON.parse(theirs)), null, 2) + '\n';
  }
  catch { return null; }
}
