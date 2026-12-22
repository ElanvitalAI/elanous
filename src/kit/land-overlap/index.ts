import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, opsNumber } from '../ops-values/reader.js';
import { reverseImportAffectedRoots, loadScanCache, saveScanCache, type FileScan } from '../../self-implement/pwa-import-graph.js';

type Git = (args: readonly string[], opts?: { input: string }) => { status: number | null; stdout: string };
type Side = { files: readonly string[]; head?: string; roots?: readonly string[] };
const yaml = (file: string) => parse(readFileSync(join(policiesDir(), file), 'utf8'));
const defaults = yaml('land-overlap.yaml');
const scopes: Record<string, string[]> = defaults.scopes;
for (const r of yaml('diff-ratchets.yaml').ratchets) if (r.touches) scopes[r.id] = [r.test, ...r.touches];
const source = (p: string) => /\.[cm]?tsx?$/.test(p);
const read = (git: Git, args: string[], input?: string) => {
  const r = git(args, input === undefined ? undefined : { input });
  if (r.status !== 0 || input === undefined && r.stdout.includes('\uFFFD')) throw Error('Unreadable Git input');
  return r.stdout;
};

// The checkout may be neither PR. Overlay the left delta on the immutable right tree.
// Reuse changed-tsc's AST scans by blob, keeping only the latest tree.
function commonRoots(git: Git, a: Side, b: Side, left: string[], right: string[]) {
  if (!a.head || !b.head) return null;
  const persistent = process.env.ELANOUS_IMPORT_SCAN_CACHE !== '0' && !process.env.BUN_TEST;
  const scans = memory ??= persistent ? loadScanCache('.land') : new Map<string, FileScan>();
  const sizes = new Map<string, number>();
  const blobs = new Map<string, string>();
  const overlay = (head: string, files: string[]) => {
    const rows = read(git, ['--literal-pathspecs', 'ls-tree', '-rlz', head, '--', ...files]);
    for (const row of rows.split('\0').filter(Boolean)) {
      const [, oid, size, file] = /^\d+ blob (\w+) +([0-9]+)\t(.*)$/s.exec(row) ?? [];
      if (!file || !oid || !/\.[cm]?(tsx?|js)$/.test(file)) continue;
      blobs.set(file, oid);
      if (source(file)) sizes.set(oid, Number(size));
    }
  };
  overlay(b.head, ['src', 'scripts', 'test', ...right]);
  const own = a.files.filter(source);
  for (const file of own) blobs.delete(file);
  overlay(a.head, own);
  if ([...left, ...right].some(p => !blobs.has(p))) return null;
  // Bound cold reads by the same byte budget as gate snapshots.
  const { cutSnapshotBatches } = require('../../../scripts/release-loop/gate-cut-snapshot.js') as typeof import('../../../scripts/release-loop/gate-cut-snapshot.js');
  const groups = cutSnapshotBatches([...sizes].filter(([id]) => !scans.has(id)).map(([id, size]) => ({ id, size })));
  const groupOf = new Map(groups.flatMap(g => g.map(row => [row.id, g] as const)));
  const contents = new Map<string, string>();
  const load = (id: string) => {
    if (!sizes.has(id) || scans.has(id)) return '';
    if (!contents.has(id)) {
      const group = groupOf.get(id)!;
      const bytes = Buffer.from(read(git, ['cat-file', '--batch'], group.map(row => row.id).join('\n') + '\n'));
      contents.clear();
      let pos = 0;
      for (const row of group) {
        const end = bytes.indexOf(10, pos);
        if (bytes.toString('ascii', pos, end) !== row.id + ' blob ' + row.size || bytes[end + 1 + row.size] !== 10)
          throw Error('Incomplete Git batch');
        contents.set(row.id, bytes.toString('utf8', end + 1, end + 1 + row.size));
        pos = end + 2 + row.size;
      }
    }
    return contents.get(id)!;
  };
  const graph = reverseImportAffectedRoots('/', new Set(left), {
    listFiles: () => [...blobs.keys()].filter(source),
    readFile(path) {
      const id = blobs.get(relative('/', path).split(sep).join('/'));
      if (!id) throw Error('Missing source');
      return load(id);
    },
    blobScans: { blobs, scans },
  }, new Set(right));
  const live = new Set(blobs.values());
  for (const id of scans.keys()) if (!live.has(id)) scans.delete(id);
  if (persistent && graph.roots && groups.length) saveScanCache(scans, '.land');
  return graph.roots && graph.typeImporters ? [...graph.typeImporters].filter(p => graph.roots.has(p)) : null;
}
let memory: Map<string, FileScan> | undefined;

export function landOverlap(a: Side, b: Side, git?: Git, relevant: readonly string[] = [], includeAllOwn = false) {
  const own = new Set(relevant.length && !includeAllOwn ? a.files.filter(source) : a.files);
  const matches = (p: string, patterns: readonly string[]) => patterns.some(g => new Bun.Glob(g).match(p));
  const paths = b.files.filter(p => own.has(p) || matches(p, relevant));
  const ratchets = Object.keys(scopes).filter(id => [a, b].every(s => s.files.some(p => matches(p, scopes[id]!))));
  const left = [...new Set([...a.files, ...(a.roots ?? [])])].filter(source), right = b.files.filter(source);
  let types: string[] | null = [];
  if (left.length && right.length && git) {
    try { types = commonRoots(git, a, b, left, right); } catch { types = null; }
  }
  const min = types?.length ? opsNumber('land-overlap.yaml#type_roots_min') : Infinity;
  const verdict = paths.length || (types && types.length >= min) ? 'overlapping'
    : types === null || types.length || ratchets.length ? 'touching' : 'disjoint';
  return { paths, types, ratchets, verdict, ownFiles: a.files, mainFiles: b.files } as const;
}

export function mainOverlap(git: Git, head: string, main: string, since?: string, relevant?: readonly string[], includeAllOwn = false) {
  try {
    if (!/^[a-f0-9]{40}$/.test(main)) main = read(git, ['rev-parse', '--verify', main + '^{commit}']).trim();
    const base = read(git, ['merge-base', main, head]).trim();
    const diff = (from: string, to: string) => {
      const raw = read(git, ['diff', '--no-renames', '--name-only', '-z', from, to]);
      if (raw && !raw.endsWith('\0')) throw Error('Truncated diff');
      return raw.split('\0').filter(Boolean);
    };
    const files = diff(base, head);
    let roots: string[] = [];
    if (includeAllOwn && relevant?.length) {
      // Checks are roots too: a main edit to their imported inputs invalidates the receipt.
      const tree = read(git, ['ls-tree', '-r', '--name-only', '-z', main]);
      if (tree && !tree.endsWith('\0')) throw Error('Truncated tree');
      const patterns = relevant.map(p => new Bun.Glob(p));
      roots = tree.split('\0').filter(p => p && patterns.some(g => g.match(p)));
    }
    return landOverlap({ head, files, roots }, { head: main, files: diff(since ?? base, main) }, git, relevant, includeAllOwn);
  } catch { return null; }
}
