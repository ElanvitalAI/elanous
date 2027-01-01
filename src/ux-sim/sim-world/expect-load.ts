// SIM-WORLD-REGISTRY-NO-SHARED-EDIT (#126458 P0): expectation rows live in per-world fragments
// `worlds/expect/<world>.json` so no two seats ever edit the same file. The legacy single
// `worlds/sim-world-expect.json` still wins when present (kernel.test fixtures, --expect-file),
// and a tree with neither is a loud load failure, never a silently empty table.
// Rule 14 (OPS-RULES §14): absent (no table) → throw; malformed (foreign key, duplicate key, bad row) → throw.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseSimWorldExpectTable } from './expect.js';
import type { SimWorldExpectEntry, SimWorldExpectTable } from './types.js';
import { discoverSimWorldIds } from './world-registry.js';

// Bun's JSON.parse SyntaxError reports the caller's location, not the JSON input.
// Walk only malformed JSON to locate the first invalid token without guessing from that stack.
function jsonErrorLine(text: string): number {
  let i = 0;
  const whitespace = () => { while (i < text.length && /[\t\n\r ]/u.test(text[i]!)) i++; };
  const fail = (): never => { throw i; };
  const string = () => {
    if (text[i++] !== '"') return fail();
    while (i < text.length) {
      const c = text[i++]!;
      if (c === '"') return;
      if (c.charCodeAt(0) < 0x20) { i--; return fail(); }
      if (c === '\\') {
        const escape = text[i++];
        if (escape === 'u') {
          for (let n = 0; n < 4; n++) { if (!/[0-9a-f]/iu.test(text[i] ?? '')) return fail(); i++; }
        } else if (!escape || !'"\\/bfnrt'.includes(escape)) { i--; return fail(); }
      }
    }
    return fail();
  };
  const value = (): void => {
    whitespace();
    const c = text[i];
    if (c === '"') return string();
    if (c === '{' || c === '[') {
      i++; whitespace();
      const close = c === '{' ? '}' : ']';
      if (text[i] === close) { i++; return; }
      while (true) {
        whitespace();
        if (c === '{') { if (text[i] !== '"') return fail(); string(); whitespace(); if (text[i++] !== ':') { i--; return fail(); } }
        value(); whitespace();
        if (text[i] === close) { i++; return; }
        if (text[i++] !== ',') { i--; return fail(); }
      }
    }
    for (const literal of ['true', 'false', 'null']) if (text.startsWith(literal, i)) { i += literal.length; return; }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u.exec(text.slice(i));
    if (number) { i += number[0].length; return; }
    return fail();
  };
  try { value(); whitespace(); if (i !== text.length) fail(); } catch { /* i is the offending offset */ }
  return text.slice(0, i).split('\n').length;
}

type LoadedExpectFile = {
  table: SimWorldExpectTable;
  duplicateOf?: string;
};

function readExpectFile(file: string, knownWorlds: ReadonlySet<string>): LoadedExpectFile {
  const text = readFileSync(file, 'utf8');
  try {
    const table = parseSimWorldExpectTable(text, { knownWorlds });
    const raw = JSON.parse(text) as { duplicateOf?: unknown };
    if (raw.duplicateOf !== undefined && (typeof raw.duplicateOf !== 'string' || !raw.duplicateOf.trim())) {
      throw new Error('sim-world expect duplicateOf must be a non-empty source label');
    }
    return { table, ...(raw.duplicateOf === undefined ? {} : { duplicateOf: raw.duplicateOf }) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const position = /position (\d+)/u.exec(message);
    const explicitLine = /line (\d+)/iu.exec(message);
    const line = explicitLine ? Number(explicitLine[1]) : position ? text.slice(0, Number(position[1])).split('\n').length
      : error instanceof SyntaxError ? jsonErrorLine(text) : null;
    throw new Error(`${file}${line === null ? '' : `:${line}`}: ${message}`);
  }
}

/** Load the expectation table: legacy single file first, else discover `expect/<world>.json` and `expect/<world>/*.json` shards. */
export function readSimWorldExpectTable(legacyFile: string): SimWorldExpectTable {
  const worldsDir = dirname(legacyFile);
  const knownWorlds = new Set<string>([...discoverSimWorldIds(), ...discoverSimWorldIds(worldsDir)]);
  if (existsSync(legacyFile)) return readExpectFile(legacyFile, knownWorlds).table;
  const fragmentDir = join(worldsDir, 'expect');
  if (!existsSync(fragmentDir)) throw new Error(`sim-world expect table not found: ${legacyFile} (and no ${fragmentDir} fragments)`);
  const dirEntries = readdirSync(fragmentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const jsonFiles = dirEntries.filter((e) => e.isFile() && e.name.endsWith('.json'));
  const shardDirs = dirEntries.filter((e) => e.isDirectory());
  if (jsonFiles.length === 0 && shardDirs.length === 0) throw new Error(`sim-world expect fragment dir is empty: ${fragmentDir}`);
  const entries: Record<string, SimWorldExpectEntry> = {};
  const sourceByKey = new Map<string, string>();
  const duplicateOfBySource = new Map<string, string>();
  const mergeFile = (world: string, label: string, filePath: string, requireNonEmpty: boolean): void => {
    const loaded = readExpectFile(filePath, knownWorlds);
    const rows = Object.entries(loaded.table.entries);
    if (loaded.duplicateOf) duplicateOfBySource.set(label, loaded.duplicateOf);
    if (requireNonEmpty && rows.length === 0) throw new Error(`sim-world expect shard is empty: ${filePath}`);
    for (const [key, row] of rows) {
      // A case-only filename alias can be left by a main/PR merge on case-sensitive filesystems.
      // Keep the lowercase path as the canonical row, but preserve the loud duplicate guard for
      // unrelated shards (Rule 14).
      const prior = sourceByKey.get(key);
      if (prior) {
        const declaredAlias = loaded.duplicateOf === prior || duplicateOfBySource.get(prior) === label;
        if (declaredAlias && isDeepStrictEqual(entries[key], row)) continue;
        if (prior.toLowerCase() !== label.toLowerCase()) {
          throw new Error(`sim-world expect key duplicated across fragments: ${key}`);
        }
        if (label === label.toLowerCase() && prior !== prior.toLowerCase()) {
          entries[key] = row;
          sourceByKey.set(key, label);
        }
        continue;
      }
      if (!key.startsWith(`${world}/`)) throw new Error(`sim-world expect fragment ${label} holds a foreign key: ${key}`);
      entries[key] = row;
      sourceByKey.set(key, label);
    }
  };
  for (const entry of jsonFiles) {
    const world = entry.name.replace(/\.json$/u, '');
    mergeFile(world, entry.name, join(fragmentDir, entry.name), false);
  }
  for (const dir of shardDirs) {
    const world = dir.name;
    const worldShardDir = join(fragmentDir, world);
    const shards = readdirSync(worldShardDir).filter((name) => name.endsWith('.json')).sort();
    if (shards.length === 0) throw new Error(`sim-world expect shard dir is empty: ${worldShardDir}`);
    for (const shard of shards) {
      mergeFile(world, `${world}/${shard}`, join(worldShardDir, shard), true);
    }
  }
  return { schema: 1, entries };
}
