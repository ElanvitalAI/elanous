import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { parse } from 'yaml';
import { parseOpsRegistry, splitKey, type OpsRegistry } from './index.js';

type ObjectMap = Record<string, unknown>;
const object = (value: unknown): value is ObjectMap => !!value && typeof value === 'object' && !Array.isArray(value);

/** Combine the legacy registry with named pieces. The same function is used for disk and Git revisions. */
export function combineOpsRegistry(baseText: string, baseName: string, pieces: readonly { name: string; text: string }[]): OpsRegistry {
  const base: unknown = parse(baseText);
  if (!object(base)) throw new Error(`${baseName}: invalid registry`);
  const merged: ObjectMap = { ...base, keys: { ...(object(base.keys) ? base.keys : {}) }, deferred: { ...(object(base.deferred) ? base.deferred : {}) } };
  const keys = merged.keys as ObjectMap, deferred = merged.deferred as ObjectMap;
  const sources = new Map<string, string>();
  for (const key of [...Object.keys(keys), ...Object.keys(deferred)]) {
    if (sources.has(key)) throw new Error(`${key}: duplicate in ${baseName} and ${baseName}`);
    sources.set(key, baseName);
  }
  for (const piece of pieces) {
    let doc: unknown;
    try { doc = parse(piece.text); } catch (e) { throw new Error(`${piece.name}: ${String(e)}`); }
    if (!object(doc) || !object(doc.keys) || (doc.deferred !== undefined && !object(doc.deferred))) throw new Error(`${piece.name}: expected keys and optional deferred mappings`);
    for (const [section, target] of [['keys', keys], ['deferred', deferred]] as const) {
      const rows = doc[section]; if (!object(rows)) continue;
      for (const [key, value] of Object.entries(rows)) {
        const previous = sources.get(key);
        if (previous) throw new Error(`${key}: duplicate in ${previous} and ${piece.name}`);
        if (splitKey(key)?.file !== piece.name) throw new Error(`${piece.name}: ${key} belongs to a different policy`);
        sources.set(key, piece.name); target[key] = value;
      }
    }
  }
  return parseOpsRegistry(merged);
}

/** Missing piece directory supports installations and branches from before this format; all other I/O errors fail. */
export function readOpsRegistry(path: string): OpsRegistry {
  const dir = join(dirname(path), 'ops-values');
  const pieces: { name: string; text: string }[] = [];
  const walk = (folder: string): void => {
    let entries;
    try { entries = readdirSync(folder, { withFileTypes: true }); }
    catch (e) {
      if (folder === dir && (e as NodeJS.ErrnoException).code === 'ENOENT') {
        let missing = false;
        try { lstatSync(dir); } catch (le) { missing = (le as NodeJS.ErrnoException).code === 'ENOENT'; }
        if (missing) return;
      }
      throw new Error(`${relative(dir, folder) || dir}: ${String(e)}`);
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = join(folder, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith('.yaml')) {
        const name = relative(dir, file).split('\\').join('/');
        try { pieces.push({ name, text: readFileSync(file, 'utf8') }); }
        catch (e) { throw new Error(`${name}: ${String(e)}`); }
      }
    }
  };
  walk(dir);
  return combineOpsRegistry(readFileSync(path, 'utf8'), basename(path), pieces);
}
