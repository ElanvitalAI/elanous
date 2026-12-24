import { assessRow, type Measurement } from '../undo-records/assessment.js';
import { currentHashes, keepsParts, readUndoStore, rowTextHash, type RowParts, undoStoreRoot } from '../undo-records/store.js';
import { sealedOnly } from '../undo-records/seal.js';
import { recordPathsEligible } from './record-eligibility.js';
import { isUndoProductPath } from '../undo-records/product-path.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';

/** Fail closed if the policy cannot be read. */
function syntheticUniversePolicy(): (text: string) => boolean {
  try {
    const policy = parse(readFileSync(join(policiesDir(), 'judging.yaml'), 'utf8'));
    const terms: unknown = policy?.undo_records?.real_universe_terms;
    if (!Array.isArray(terms) || !terms.length || !terms.every(term => typeof term === 'string' && term.trim())) return () => false;
    return text => !terms.some(term => text.toLocaleLowerCase().includes(term.toLocaleLowerCase()));
  } catch { return () => false; }
}

/** One immutable view per judge round. Any unreadable evidence falls back to the reader. */
export function undoRowRound(stateRoot: string, repo: string, main: string, storeRoot: () => string = () => stateRoot) {
  const syntheticUniverseAllowed = syntheticUniversePolicy();
  let rows: readonly RowParts[] = [], sealedRows: readonly RowParts[] = [], records: readonly Measurement[] = [];
  let error: string | undefined;
  try {
    const root = storeRoot(), store = readUndoStore(root);
    records = sealedOnly(root, store.records).records;
    rows = store.rows;
    sealedRows = sealedOnly(root, store.rows).records;
  } catch (e) { error = e instanceof Error ? e.message : String(e); }
  const hashes = new Map<string, ReturnType<typeof currentHashes> | null>();
  const fingerprints = new Map<string, string>();
  const current = (scene: string, files: readonly string[]) => {
    if (!hashes.has(scene)) {
      try {
        const allFiles = [...new Set(records.filter(r => r.scene === scene).flatMap(r => Object.keys(r.productFiles)))];
        hashes.set(scene, currentHashes(repo, main, scene, allFiles, { omitUnreadableProducts: true }));
      } catch { hashes.set(scene, null); }
    }
    const value = hashes.get(scene);
    return value ? { sceneFiles: value.sceneFiles, productFiles: Object.fromEntries(files.map(f => [f, value.productFiles[f]!])) } : null;
  };
  const proven = (cell: string, id: string, text: string, proofScene: string, passedScenes: ReadonlySet<string>, requirePassedScene = false): Measurement[] | undefined => {
    try {
      const row = [...rows].reverse().find(r => r.cell === cell && r.row === id);
      if (!row || row.textHash !== rowTextHash(text) || (row.scene !== proofScene && !passedScenes.has(row.scene))) return;
      if (requirePassedScene && !passedScenes.has(row.scene)) return;
      const relevant = records.filter(r => r.cell === cell && r.row === id && r.scene === row.scene && recordPathsEligible(Object.keys(r.productFiles)) && productPatch(r) && redNamesRow(r.firstRedLine, id, text, r.part));
      const descriptor = { cell, id, textHash: row.textHash, scene: row.scene, parts: row.parts };
      const hashesFor = (record: Measurement) => current(row.scene, Object.keys(record.productFiles));
      if (!assessRow(descriptor, hashesFor, relevant).proven) return;
      const accepted = relevant.filter(record => {
        const part = row.parts.find(p => p.text === record.part);
        return !!part && assessRow({ ...descriptor, parts: [part] }, hashesFor, [record]).proven;
      });
      return row.parts.map(part => accepted.filter(record => record.part === part.text).sort((a, b) => b.time.localeCompare(a.time))[0]).filter(r => r !== undefined);
    } catch { /* malformed or unreadable record */ }
  };
  const assess = (cell: string, id: string, text: string, proofScene: string, passedScenes: ReadonlySet<string>, requirePassedScene = false) =>
    proven(cell, id, text, proofScene, passedScenes, requirePassedScene)?.map(r => r.time).sort().at(-1);
  return Object.assign(assess, {
    count: records.length, error,
    evidence: (cell: string, id: string, text: string, proofScene: string, passedScenes: ReadonlySet<string>) => {
      const found = proven(cell, id, text, proofScene, passedScenes);
      if (!found) return undefined;
      return JSON.stringify(found.map(r => ({ part: r.part, lines: r.patch.split("\n").filter(line => /^[+-]/u.test(line) && !line.startsWith('--- ') && !line.startsWith('+++ ')), firstRedLine: r.firstRedLine, commit: r.commit, greenSeeds: r.greenSeeds.length })));
    },
    // Lists written before lists were sealed still count; every earlier part must remain in the latest list.
    receiptPartsIntact: (cell: string, id: string) => {
      const history = rows.filter(row => row.cell === cell && row.row === id), latest = history.at(-1);
      return !!latest && history.every(row => (!('seal' in row) || sealedRows.includes(row)) && row.parts.length <= latest.parts.length && keepsParts(row.parts, latest.parts));
    },
    syntheticUniverseAllowed,
    missingScene: (cell: string, id: string, passedScenes: ReadonlySet<string>) => {
      const row = [...rows].reverse().find(r => r.cell === cell && r.row === id);
      return row && !passedScenes.has(row.scene) ? row.scene : undefined;
    },
    scenes: (cell: string) => [...new Set(records.filter(r => r.cell === cell).map(r => r.scene))],
    fingerprint: (cell: string) => {
      if (!fingerprints.has(cell)) {
        const entries = records.filter(r => r.cell === cell).map(r => [(r as Measurement & { seal: string }).seal, current(r.scene, Object.keys(r.productFiles))]);
        fingerprints.set(cell, entries.length ? createHash('sha256').update(JSON.stringify(entries)).digest('hex') : '');
      }
      return fingerprints.get(cell)!;
    },
  });
}

/** The measuring door accepts only product paths. Recheck sealed older records conservatively. */
function productPatch(record: Measurement): boolean {
  const paths = Object.keys(record.productFiles);
  if (!paths.length || paths.some(path => !isUndoProductPath(path))) return false;
  const changed = [...record.patch.matchAll(/^--- a\/(.+)$/gmu)].map(m => m[1]!);
  return changed.length > 0 && paths.every(p => changed.includes(p)) && changed.every(p => paths.includes(p)) && /^-(?!-)\s*(?!\/\/|\/\*|\*|$)\S/mu.test(record.patch);
}

/** A diagnostic must identify a distinctive word from the promise, not just an exception or dump. */
function redNamesRow(raw: string, id: string, text: string, part: string): boolean {
  // The exception's name says nothing; the message after it must name the row.
  const lines = raw.split(/\r?\n/u);
  const first = (lines.shift() ?? '').replace(/^\s*\w*Error(?:\s*\[[^\]]+\])?:\s*/iu, '');
  // A raw dump cannot establish a diagnostic merely by containing promise words.
  if (/^\s*[{[]/u.test(first)) {
    let depth = 0, quoted = false, escaped = false, closed = false, outside = '';
    const diagnostic = [first, ...lines.filter(line => /^\s*(?:expected|observed|received)\s*:/iu.test(line))].join('\n');
    for (let i = diagnostic.search(/\S/u); i < diagnostic.length; i++) {
      const ch = diagnostic[i]!;
      if (quoted) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') quoted = false; }
      else if (ch === '"') quoted = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') { if (depth > 0 && --depth === 0) closed = true; }
      else if (depth === 0) outside += ch;
    }
    if (!closed || depth !== 0 || !/\bexpected\b/iu.test(outside) || !/\b(?:observed|received)\b/iu.test(outside)) return false;
  }
  if (/^\s*Expected values to be \w+(?: [\w-]+)?\s*:?\s*$/iu.test(first)) return false;
  const red = [first, ...lines.filter(line => /^\s*(?:expected|observed|received)\s*:/iu.test(line))].join('\n');
  if (!red || /\bENOENT\b|^\s*at\s|^\s*Expected values to be \w+(?: [\w-]+)?\s*:?\s*$/iu.test(red)) return false;
  const named = new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\b`, 'iu').test(red) ||
    (!!part.trim() && red.toLowerCase().includes(part.trim().toLowerCase())) || (!!text.trim() && red.toLowerCase().includes(text.trim().toLowerCase()));
  const terms = `${text} ${part}`.toLowerCase().match(/[\p{L}\p{N}_-]{4,}/gu) ?? []; // source: #54762
  const common = new Set(['that', 'this', 'with', 'without', 'from', 'when', 'then', 'scene', 'record', 'part', 'row', 'file', 'files', 'present', 'line', 'every', 'counts', 'measured']);
  const words = new Set(terms.filter(w => !common.has(w)));
  const redWords = new Set(red.toLowerCase().match(/[\p{L}\p{N}_-]{4,}/gu) ?? []); // source: #54762
  return named || [...words].filter(w => redWords.has(w)).length >= 2; // source: #54762
}

/** The production review context reads undo records from the one instance store. */
export const liveUndoReviewContext = (stateRoot: string, repo: string, main: string | null) => ({ stateRoot, repo, main, undoRoot: undoStoreRoot });
