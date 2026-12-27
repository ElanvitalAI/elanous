import { assessRow, type Measurement } from '../undo-records/assessment.js';
import { currentHashes, keepsParts, readUndoStore, rowTextHash, type RowParts, undoStoreRoot } from '../undo-records/store.js';
import { sealedOnly } from '../undo-records/seal.js';
import { recordPathsEligible } from './record-eligibility.js';
import { isUndoProductPath } from '../undo-records/product-path.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import ts from 'typescript';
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
  let root: string | undefined;
  try {
    root = storeRoot();
    const store = readUndoStore(root);
    records = sealedOnly(root, store.records).records;
    rows = store.rows;
    sealedRows = sealedOnly(root, store.rows).records;
  } catch (e) { error = e instanceof Error ? e.message : String(e); }
  const hashes = new Map<string, ReturnType<typeof currentHashes> | null>();
  const fingerprints = new Map<string, string>();
  const vetoFingerprints = new Map<string, string | undefined>();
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
      return row.parts.map(part => accepted.map((record, index) => ({ record, index })).filter(({ record }) => record.part === part.text).sort((a, b) => b.record.time.localeCompare(a.record.time) || b.index - a.index)[0]?.record).filter(r => r !== undefined);
    } catch { /* malformed or unreadable record */ }
  };
  const assess = (cell: string, id: string, text: string, proofScene: string, passedScenes: ReadonlySet<string>, requirePassedScene = false) =>
    proven(cell, id, text, proofScene, passedScenes, requirePassedScene)?.map(r => r.time).sort().at(-1);
  return Object.assign(assess, {
    count: records.length, error, path: root ? join(root, 'undo-records') : undefined,
    evidence: (cell: string, id: string, text: string, proofScene: string, passedScenes: ReadonlySet<string>) => {
      const found = proven(cell, id, text, proofScene, passedScenes);
      if (!found) return undefined;
      return JSON.stringify(found.map(r => ({ part: r.part, lines: r.patch.split("\n").filter(line => /^[+-]/u.test(line) && !line.startsWith('--- ') && !line.startsWith('+++ ')), firstRedLine: r.firstRedLine, commit: r.commit, greenSeeds: r.greenSeeds.length })));
    },
    seal: (cell: string, id: string, text: string, proofScene: string, passedScenes: ReadonlySet<string>) => {
      const found = proven(cell, id, text, proofScene, passedScenes);
      if (!found) return undefined;
      return JSON.stringify(found.map(r => (r as Measurement & { readonly seal: string }).seal));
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
    vetoFingerprint: (cell: string): string | undefined => {
      if (!vetoFingerprints.has(cell)) {
        try {
          const latest = new Map<string, Measurement>();
          for (const record of records) if (record.cell === cell) latest.set(record.row, record);
          const entries = [...latest.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, record]) => {
            const row = [...rows].reverse().find(r => r.cell === cell && r.row === id && r.textHash === record.rowHash && r.scene === record.scene && r.parts.length > 0 && r.parts.every(p => records.some(m => m.cell === cell && m.row === id && m.rowHash === r.textHash && m.scene === r.scene && m.part === p.text)));
            if (!row) return null;
            const sceneFiles = runtimeSceneFiles(repo, record);
            return sceneFiles && [id, row.textHash, row.parts, sceneFiles];
          });
          vetoFingerprints.set(cell, entries.length && entries.every(Boolean) ? createHash('sha256').update(JSON.stringify(entries)).digest('hex') : undefined);
        } catch { vetoFingerprints.set(cell, undefined); }
      }
      return vetoFingerprints.get(cell);
    },
    fingerprint: (cell: string) => {
      if (!fingerprints.has(cell)) {
        const entries = records.filter(r => r.cell === cell).map(r => [(r as Measurement & { seal: string }).seal, current(r.scene, Object.keys(r.productFiles))]);
        fingerprints.set(cell, entries.length ? createHash('sha256').update(JSON.stringify(entries)).digest('hex') : '');
      }
      return fingerprints.get(cell)!;
    },
  });
}

const sealedReads = new Map<string, string>();
let sealedReadBytes = 0;

/** Successful immutable reads can be reused; failures must be retried on a later round. */
function sealedRead(repo: string, commit: string, path: string): string {
  const policy = parse(readFileSync(join(policiesDir(), 'judging.yaml'), 'utf8'))?.undo_records;
  const timeout = policy?.sealed_read_timeout_ms, limit = policy?.sealed_read_cache_bytes;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || !Number.isSafeInteger(limit) || limit <= 0 || !/^[a-f0-9]{40,64}$/u.test(commit)) throw new Error('Invalid sealed read policy or commit');
  const key = JSON.stringify([repo, commit, path]);
  const cached = sealedReads.get(key);
  if (cached !== undefined) return cached;
  const result = gitAt(repo, { timeoutMs: timeout })(['show', `${commit}:${path}`], { env: { GIT_NO_LAZY_FETCH: '1' } });
  if (result.status !== 0) throw new Error(result.stderr);
  const size = Buffer.byteLength(key) + Buffer.byteLength(result.stdout);
  while (sealedReads.size && sealedReadBytes + size > limit) {
    const first = sealedReads.entries().next().value!;
    sealedReads.delete(first[0]);
    sealedReadBytes -= Buffer.byteLength(first[0]) + Buffer.byteLength(first[1]);
  }
  if (size <= limit) { sealedReads.set(key, result.stdout); sealedReadBytes += size; }
  return result.stdout;
}

/** Stored hashes do not label type-only imports; inspect the sealed commit to classify explicit type imports. */
function runtimeSceneFiles(repo: string, record: Measurement): [string, string][] | undefined {
  try {
    const paths = Object.keys(record.sceneFiles).filter(p => !p.includes('#'));
    const imports = new Map<string, Array<{ target: string; typeOnly: boolean }>>();
    const roots: string[] = [];
    for (const key of Object.keys(record.sceneFiles).filter(p => p.includes('#'))) {
      const [pack, id] = key.split('#');
      const data = parse(sealedRead(repo, record.commit, pack)) as { scenarios?: { id?: string; module?: string }[] };
      const module = data.scenarios?.find(s => s.id === id)?.module;
      if (!module || !paths.includes(module)) return undefined;
      roots.push(module);
    }
    if (!roots.length) return undefined;
    for (const path of paths) {
      if (!/\.[cm]?[jt]sx?$/u.test(path)) continue;
      const source = sealedRead(repo, record.commit, path);
      const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
      const add = (spec: string, typeOnly: boolean) => {
        if (!spec.startsWith('.')) return;
        const target = posix.normalize(posix.join(posix.dirname(path), spec)).replace(/\.[cm]?js$/u, '');
        const resolved = paths.find(p => p === target || p.replace(/\.[cm]?[jt]sx?$/u, '') === target || p.replace(/\/index\.[cm]?[jt]sx?$/u, '') === target);
        if (resolved) imports.set(path, [...(imports.get(path) ?? []), { target: resolved, typeOnly }]);
      };
      const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const clause = node.importClause;
          const named = clause?.namedBindings;
          add(node.moduleSpecifier.text, !!clause && (clause.isTypeOnly || (!clause.name && !!named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every(e => e.isTypeOnly))));
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
          add(node.moduleSpecifier.text, node.isTypeOnly || (!!node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.length > 0 && node.exportClause.elements.every(e => e.isTypeOnly)));
        } else if (ts.isCallExpression(node) && node.arguments.length && ts.isStringLiteral(node.arguments[0]!) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
          add(node.arguments[0]!.text, false);
        } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) add(node.argument.literal.text, true);
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    const runtime = new Set<string>();
    const visitRuntime = (path: string): void => {
      if (runtime.has(path)) return;
      runtime.add(path);
      for (const edge of imports.get(path) ?? []) if (!edge.typeOnly) visitRuntime(edge.target);
    };
    roots.forEach(visitRuntime);
    return Object.entries(record.sceneFiles).filter(([path]) => path.includes('#') || runtime.has(path)).sort(([a], [b]) => a.localeCompare(b));
  } catch { return undefined; }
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
