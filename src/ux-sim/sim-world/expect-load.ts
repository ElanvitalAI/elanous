// SIM-WORLD-REGISTRY-NO-SHARED-EDIT (#126458 P0): expectation rows live in per-world fragments
// `worlds/expect/<world>.json` so no two seats ever edit the same file. The legacy single
// `worlds/sim-world-expect.json` still wins when present (kernel.test fixtures, --expect-file),
// and a tree with neither is a loud load failure, never a silently empty table.
// Rule 14 (OPS-RULES §14): absent (no table) → throw; malformed (foreign key, duplicate key, bad row) → throw.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseSimWorldExpectTable } from './expect.js';
import type { SimWorldExpectEntry, SimWorldExpectTable } from './types.js';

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

function readExpectFile(file: string): SimWorldExpectTable {
  const text = readFileSync(file, 'utf8');
  try {
    return parseSimWorldExpectTable(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const position = /position (\d+)/u.exec(message);
    const explicitLine = /line (\d+)/iu.exec(message);
    const line = explicitLine ? Number(explicitLine[1]) : position ? text.slice(0, Number(position[1])).split('\n').length
      : error instanceof SyntaxError ? jsonErrorLine(text) : null;
    throw new Error(`${file}${line === null ? '' : `:${line}`}: ${message}`);
  }
}

/** Load the expectation table: legacy single file first, else discover `expect/<world>.json` fragments. */
export function readSimWorldExpectTable(legacyFile: string): SimWorldExpectTable {
  if (existsSync(legacyFile)) return readExpectFile(legacyFile);
  const fragmentDir = join(dirname(legacyFile), 'expect');
  if (!existsSync(fragmentDir)) throw new Error(`sim-world expect table not found: ${legacyFile} (and no ${fragmentDir} fragments)`);
  const fragments = readdirSync(fragmentDir).filter((name) => name.endsWith('.json')).sort();
  if (fragments.length === 0) throw new Error(`sim-world expect fragment dir is empty: ${fragmentDir}`);
  const entries: Record<string, SimWorldExpectEntry> = {};
  for (const name of fragments) {
    const world = name.replace(/\.json$/u, '');
    const table = readExpectFile(join(fragmentDir, name));
    for (const [key, row] of Object.entries(table.entries)) {
      // duplicate first: a second fragment claiming an existing key is reported as the
      // cross-fragment duplicate it is, not masked as a foreign-key error (Rule 14).
      if (key in entries) throw new Error(`sim-world expect key duplicated across fragments: ${key}`);
      if (!key.startsWith(`${world}/`)) throw new Error(`sim-world expect fragment ${name} holds a foreign key: ${key}`);
      entries[key] = row;
    }
  }
  return { schema: 1, entries };
}
