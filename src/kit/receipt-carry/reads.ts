// RECEIPT-CARRY-READS — which tests of a PR read what main changed. #49906 was GREEN, main then changed `fleet-pool.ts`, which the PR's
// test only imports, and a rule that looked at the PR's own files carried a GREEN that was no longer true.
// Observe = the PR merged into the asked main, as a git tree (nothing is checked out). Judge = one step: what the test, and the PR's
// own files it goes through, name by a relative path; and the data files these and the modules they name mention. A name that is built
// at run time cannot be read, so its test counts as reached. Hand over = the reached tests, or null when the tree cannot be read.
import { posix } from 'node:path';
import type { gitAt } from '../../git-fs/smart-run.js';

type Git = ReturnType<typeof gitAt>;
const CODE = /\.[cm]?[jt]sx?$/, TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const NAMED = /(['"`])(\.{1,2}(?:\/[^'"`\n$]*)?)\1/g;
const BUILT = /\bimport\(\s*(?!['"`])|(['"`])\.{1,2}\/[^'"`\n]*\$\{/;
// A file read whose name is not written out: neither a literal, nor a path that ends in one.
const READ = /\b(?:readFile(?:Sync)?|readdir(?:Sync)?|createReadStream|Bun\.file|Glob)\(/g;
const WRITTEN = /^\s*(?:(?:new URL|(?:path\.|posix\.)?(?:join|resolve))\()?[^;\n()]*?(['"`])[^'"`$\n]*\.\w+\1\s*(?:,\s*import\.meta\.url\s*)?[,)]/;
const built = (text: string): boolean => BUILT.test(text) || [...text.matchAll(READ)].some(m => !WRITTEN.test(text.slice(m.index + m[0].length)));
const EXT = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js'];
export const isCode = (file: string): boolean => CODE.test(file);

/** The merged tree's id, or null on a conflict. */
export function mergedTree(git: Git, main: string, head: string): string | null {
  const r = git(['merge-tree', '--write-tree', '--no-messages', main, head]), tree = r.stdout.split('\n')[0]!;
  return r.status === 0 && /^[0-9a-f]{40}$/.test(tree) ? tree : null;
}

export interface Reach {
  /** the PR's tests: its own, the pairs of its files, and every test that names one of its files */
  readonly near: readonly string[];
  /** those that read one of `files` (or are one of them) */
  reached(files: readonly string[]): string[];
}

export function reachOf(git: Git, tree: string, own: readonly string[], changed: readonly string[]): Reach {
  const list = git(['ls-tree', '-r', '--name-only', '-z', tree]);
  if (list.status !== 0 || !list.stdout) throw Error('merged tree unreadable');
  const present = new Set(list.stdout.split('\0').filter(Boolean));
  // a file main deleted is still a file the test names
  const known = new Set([...present, ...changed]);
  const texts = new Map<string, string>();
  const read = (files: readonly string[]): void => {
    const want = [...new Set(files)].filter(f => present.has(f) && !texts.has(f));
    if (!want.length) return;
    const r = git(['cat-file', '--batch'], { input: want.map(f => `${tree}:${f}\n`).join('') });
    if (r.status !== 0) throw Error('merged files unreadable');
    const out = Buffer.from(r.stdout);
    let at = 0;
    for (const file of want) {
      const end = out.indexOf(10, at), size = Number(/^[0-9a-f]{40} blob (\d+)$/.exec(out.subarray(at, end).toString())?.[1]);
      if (!Number.isInteger(size) || out[end + 1 + size] !== 10) throw Error('merged files unreadable');
      texts.set(file, out.subarray(end + 1, end + 1 + size).toString());
      at = end + 2 + size;
    }
  };
  const named = new Map<string, readonly string[]>();
  /** What a file names by a relative path: files, and folders with a trailing slash. */
  const names = (file: string): readonly string[] => named.get(file) ?? (named.set(file, [...new Set([...(texts.get(file) ?? '').matchAll(NAMED)].flatMap(m => {
    const path = posix.join(posix.dirname(file), m[2]!), stem = path.replace(/\.[cm]?jsx?$/, '');
    const hit = [path, ...EXT.map(e => stem + e)].find(p => known.has(p));
    return hit ? [hit] : path.startsWith('..') ? [] : [`${path.replace(/\/$/, '')}/`];
  }))]), named.get(file)!);

  const code = own.filter(f => isCode(f) && known.has(f)), mine = new Set(code);
  const candidates = new Set(code.filter(f => TEST.test(f)));
  const words = new Set<string>(), tests = [...present].filter(f => TEST.test(f));
  for (const file of code) {
    const dir = posix.dirname(file), stem = posix.basename(file).replace(CODE, ''), index = stem === 'index';
    for (const t of tests) if (index ? t.startsWith(`${dir}/`) : posix.dirname(t) === dir) candidates.add(t);
    const word = index ? posix.basename(dir) : stem;
    for (const tail of ["'", '"', '`', '.', ...(index ? ['/index'] : [])]) words.add(`/${word}${tail}`);
  }
  if (words.size) {
    const r = git(['grep', '-l', '-z', '-F', ...[...words].flatMap(w => ['-e', w]), tree, '--', '*.test.*', '*.spec.*']);
    if (r.status !== 0 && r.status !== 1) throw Error('importing tests unreadable');
    for (const row of r.stdout.split('\0').filter(Boolean)) candidates.add(row.slice(tree.length + 1));
  }
  read([...candidates, ...code]);
  const pair = (f: string) => f.replace(/(?:\.sim)?(?:\.(?:test|spec))?\.[cm]?[jt]sx?$/, ''), pairs = new Set(code.map(pair));
  const near = [...candidates].filter(t => TEST.test(t) && present.has(t) && (mine.has(t) || pairs.has(pair(t)) || names(t).some(f => mine.has(f)))).sort();

  /** The test and the PR's own files it goes through. */
  const through = (test: string): string[] => {
    const seen = [test];
    for (let i = 0; i < seen.length; i++) for (const f of names(seen[i]!)) if (mine.has(f) && !seen.includes(f)) seen.push(f);
    return seen;
  };
  return { near, reached(files) {
    const hit = new Set(files), data = files.map(f => {
      if (isCode(f)) return [f];
      const dir = posix.dirname(f), folder = posix.basename(dir);
      // a policy split into a folder is loaded by the folder's name
      return [posix.basename(f), ...(dir.startsWith('graphs/policies/') ? [`${folder}/`, `'${folder}'`, `"${folder}"`] : [])];
    });
    return near.filter(test => {
      const via = through(test);
      if (via.some(f => hit.has(f) || (files.length > 0 && built(texts.get(f) ?? '')))) return true;
      const direct = [...new Set(via.flatMap(f => names(f)))];
      if (direct.some(f => f.endsWith('/') ? files.some(c => c.startsWith(f)) : hit.has(f))) return true;
      if (!data.length) return false;
      read(direct.filter(isCode));
      return [...via, ...direct].some(f => { const text = texts.get(f); return text !== undefined && data.some(words => words.some(w => text.includes(w))); });
    });
  } };
}

/** The PR's own lines per file. A clean merge of main moves them but does not change them. */
export function ownLines(git: Git, base: string, head: string): Map<string, string> {
  const r = git(['diff', '--no-ext-diff', '--no-renames', '--no-color', '--binary', '-U0', base, head]);
  if (r.status !== 0) throw Error('own lines unreadable');
  const out = new Map<string, string>();
  for (const part of r.stdout.split(/^diff --git /m).slice(1)) {
    const lines = part.split('\n'), name = /^a\/(.+) b\/\1$/.exec(lines[0]!)?.[1];
    if (!name) throw Error('own lines unreadable');
    const body = lines.findIndex(l => l.startsWith('@@') || l.startsWith('GIT binary patch'));
    out.set(name, [...lines.slice(1, body < 0 ? undefined : body).filter(l => !/^(?:index|---|\+\+\+) /.test(l)), ...(body < 0 ? [] : lines.slice(body).filter(l => !l.startsWith('@@')))].join('\n'));
  }
  return out;
}
