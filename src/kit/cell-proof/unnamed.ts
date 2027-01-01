// READER-IS-TOLD-NOBODY-USES-IT (12-30): 43 cells had a scene that drives a product file no other product file names, 11 of them signed. Their scenes
// were honest and green, and no person ever met the work. The reader is told this as one fact; what it weighs stays with him.
// One look over all of main serves every cell of that commit: the answer is kept in a small file of its own, never searched for again per cell.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { withFileLockSync } from '../../storage/file-lock.js';

type Git = (...args: string[]) => string;
const PRODUCT = ['src', 'apps', 'bin', 'scripts', 'graphs', 'policies', 'plugins', 'package.json'];
const NOT_PRODUCT = [':!src/ux-sim', ':!*.test.*', ':!*.spec.*', ':!*.md', ':!*baseline*'];
const CODE = /\.[cm]?[jt]sx?$/u, ASIDE = /(?:^|\/)(?:tests?|__tests__|fixtures?|__fixtures__|testdata)\/|\.(?:test|spec|d)\.|^src\/ux-sim\//iu;
/** a file a framework finds by its name */
const ROUTE = /(?:^|\/)app\/(?:.*\/)?(?:page|layout|route|template|loading|error|not-found|default|icon|manifest|sitemap|robots)\.[jt]sx?$/u;
const stem = (path: string): string => path.replace(/\.[cm]?[jt]sx?$/u, '').replace(/\/index$/u, '');

/** Product files of one commit that no other product file names: by path, by an import, or by their bare name in quotes. A mention in a comment
 *  counts as a use, so the list errs towards «used». */
export function unnamedFiles(g: Git, main: string): string[] {
  const paths = new Map<string, Set<string>>(), words = new Map<string, Set<string>>();
  // Two different files are enough to know: one of them is not the file itself.
  const note = (map: Map<string, Set<string>>, key: string, by: string): void => { const s = map.get(key) ?? new Set(); if (s.size < 2) map.set(key, s.add(by)); };
  for (const line of g('grep', '-IoE', '-e', '[@A-Za-z0-9_./-]*/[A-Za-z0-9_.-]+|["\'`][A-Za-z0-9_.-]+["\'`]', main, '--', ...PRODUCT, ...NOT_PRODUCT).split('\n')) {
    const at = line.indexOf(':', main.length + 1); if (at < 0) continue;
    const by = line.slice(main.length + 1, at), said = line.slice(at + 1), first = said[0]!;
    if (first === '"' || first === "'" || first === '`') { note(words, stem(said.slice(1, -1)), by); continue; }
    const root = /^(?:apps\/[^/]+)\//u.exec(by)?.[0] ?? '';
    note(paths, stem(said.startsWith('.') ? posix.normalize(posix.join(posix.dirname(by), said)) : said.startsWith('@/') ? `${root}src/${said.slice(2)}` : said), by);
  }
  const started = new Set(g('grep', '-IlE', '-e', '^#!|import\\.meta\\.main|startedHere\\(', main, '--', ...PRODUCT).split('\n').map(l => l.slice(main.length + 1)));
  const other = (set: Set<string> | undefined, file: string): boolean => [...set ?? []].some(by => by !== file);
  return g('ls-tree', '-r', '--name-only', main, '--', ...PRODUCT).split('\n').filter(f => CODE.test(f) && !ASIDE.test(f) && !ROUTE.test(f) && !started.has(f)
    && !other(paths.get(stem(f)), f) && !other(words.get(posix.basename(stem(f))), f));
}

const inMind = new Map<string, readonly string[]>();
const KEPT = 24; // not-policy: main moves with every landing and the readers of one hour stand on several of them
/** Where the list of one commit is kept: one file for each full commit beside `keep`. */
export const keptAt = (keep: string, main: string): string => join(dirname(keep), `${basename(keep, '.json')}-${main}.json`);
/** The list of this commit, made once for all readers. ONE-LOOK-PER-COMMIT (12-31): one file held one commit, so readers on two commits wiped each other's
 *  list, and readers that started together each searched the whole tree. Now every commit keeps its own, and one reader looks while the others wait for it. */
export function unnamedOn(g: Git, main: string, keep?: string): readonly string[] {
  const known = inMind.get(main); if (known) return known;
  const at = keep && keptAt(keep, main);
  const kept = (): readonly string[] | undefined => { if (at) try { const k = JSON.parse(readFileSync(at, 'utf8')) as { main?: string; files?: string[] }; if (k.main === main && Array.isArray(k.files)) return k.files; } catch { /* no list yet, or half a one: it is made */ } return undefined; };
  const make = (): readonly string[] => {
    const there = kept(); if (there) return there;
    const files = unnamedFiles(g, main); if (!at) return files;
    writeFileSync(`${at}.${process.pid}.tmp`, JSON.stringify({ main, files })); renameSync(`${at}.${process.pid}.tmp`, at);
    const own = `${basename(keep, '.json')}-`, all = readdirSync(dirname(at)).filter(n => n.startsWith(own) && /-[0-9a-f]{40}\.json$/u.test(n)).map(n => join(dirname(at), n));
    if (all.length > KEPT) for (const old of all.map(p => ({ p, ms: statSync(p).mtimeMs })).sort((a, b) => b.ms - a.ms).slice(KEPT)) rmSync(old.p, { force: true });
    return files;
  };
  let files = kept();
  if (!files) { if (at) mkdirSync(dirname(at), { recursive: true }); files = at ? withFileLockSync(`${at}.lock`, make, { breakDeadHolder: true, staleMs: 120_000, retryBusyMs: 250, maxTries: 480 }) : make(); }
  inMind.clear(); inMind.set(main, files);
  return files;
}

/** The files among them that the shown scene brings in. */
export function drivenUnnamed(scene: string, unnamed: readonly string[]): string[] {
  const by = new Map(unnamed.map(f => [stem(f), f])), found = new Set<string>();
  for (const part of scene.split(/^\/\/ ===== /mu).slice(1)) {
    const file = part.slice(0, part.indexOf(' ====='));
    for (const [, spec] of part.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`](\.[^'"`]+)['"`]/gu)) {
      const hit = by.get(stem(posix.normalize(posix.join(posix.dirname(file), spec!)))); if (hit) found.add(hit);
    }
  }
  return [...found].sort();
}

/** One fact and one question. It is no verdict: the measure of the question above decides. */
export const unnamedFact = (files: readonly string[]): string => `MEASURED ON MAIN: this scene drives ${files.join(', ')}, which no other product file uses.
Ask yourself: does the promise speak of what a person gets in the product? If it does, a check that calls ${files.length > 1 ? 'these files' : 'this file'} directly has not yet looked at what that person gets: say so in the "text" of that row and weigh it by the definitions above. If the promise speaks of something else (a tool, a test, the file itself), or another check goes through the running product, this fact changes nothing. The fact alone never makes a hole.`;
