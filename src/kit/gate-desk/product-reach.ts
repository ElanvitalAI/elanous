// WHO-CALLS-THIS-IN-THE-PRODUCT: the product files that no product code reaches, only tests and scenes. On 12-31 main held 91 new ones from 85 landings,
// and 6 of their cells were green. The nightly run of main makes the list, where a checkout stands; cell-proof/uncalled-list.ts reads it for the judge.
// A false alarm costs more than a miss: every import, also one of a type only, and every name of a file in a text counts as a call.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const CODE = /\.(?:ts|tsx|js|mjs|cjs|jsx|mts|cts)$/u, TEXT = /\.(?:ya?ml|json|sh|toml|plist|html|ps1|py|swift|kt)$/u;
const TOP = /^(?:(?:src|apps|scripts|graphs|plugins|bin|proprietary|packages|policies|release|\.github|web|worker)\/|[^/]+$)/u;
/** Tests, scenes and the tools of tests, by their path: nobody asks who calls them, and their call does not count. */
export const isTestTool = (path: string): boolean => /(?:^|\/)(?:ux-sim|test|tests|__tests__|test-devices|fixtures?|__fixtures__)\/|\.(?:test|spec|fixture|sim|stories|bench)\.|test-harness|test-fixture|\.d\.ts$|(?:^|\/)test-[\w-]+\.ts|-(?:fixture|test-util|test-kit)\./u.test(path);
/** Tools of development, and test tools that only their name shows: never in the list. */
const NOT_ASKED = /^scripts\/|(?:^|[/.-])(?:sims?|scenes?|proof|harness|drivers?|testing|bench|simulation|test-helpers|test-dir)(?=[/.-])|-world\.\w+$/u;
const NOT_A_CALL = /(?:^|\/)worlds\/|package-lock|mock-scenario/u;
/** Opened by its place and not by an import: a page, a file the web server hands out, a blueprint found by the id of its request. */
const BY_PLACE = /^apps\/\w+\/public\/|^src\/mission-blueprints\/req-|^apps\/pwa\/src\/(?:app\/(?:.*\/)?(?:page|layout|route|loading|error|not-found|template|default|global-error|manifest|icon|sitemap|robots)|middleware|instrumentation)\./u;
const IMPORT = /(?:from|import|require)\s*\(?\s*(?:\/\*[^*]*\*\/\s*)?['"`]([^'"`\n]+)['"`]/gu;
const NAMED = /['"`]([\w@./$~{}-]+\.(?:ts|tsx|js|mjs|cjs))['"`]/gu, WORD = /[\w.-]+\.(?:ts|tsx|js|mjs|cjs)\b/gu;
const FOLDER = /`(\.{1,2}\/(?:[^`$]*\/)?)[^`/$]*\$\{[^`\n]*\.(?:ts|tsx|js|mjs|cjs)`/gu; // `./bodies/${id}.js`: any file under that folder
const stem = (path: string): string => posix.basename(path).replace(/\.\w+$/u, '');

/** Whether the list needs the text of this file. */
export const counts = (path: string): boolean => TOP.test(path) && (CODE.test(path) || (TEXT.test(path) && !NOT_A_CALL.test(path)));

/** A product file whose exports may be asked «who calls this»: no test, no tool, and not opened by its place. */
export const isAskedWhoCalls = (path: string): boolean => counts(path) && CODE.test(path) && !isTestTool(path) && !NOT_ASKED.test(path) && !BY_PLACE.test(path);

/** The product files that no entry point reaches, in one tree of path → text. */
export function uncalledFiles(tree: ReadonlyMap<string, string>): string[] {
  const product = [...tree.keys()].filter(p => counts(p) && CODE.test(p) && !isTestTool(p)), own = new Set(product);
  const target = (from: string, spec: string): string | undefined => {
    const base = spec.startsWith('@/') ? `apps/pwa/src/${spec.slice(2)}` : spec.startsWith('.') ? posix.join(posix.dirname(from), spec) : null;
    if (base === null) return undefined;
    const path = base.split('?')[0]!, bare = path.replace(/\.(?:js|mjs|cjs|jsx|ts|tsx)$/u, '');
    return [path, ...['.ts', '.tsx', '.js', '.mjs', '.cjs', '.cts', '.mts'].map(end => bare + end), `${path}/index.ts`, `${path}/index.tsx`, `${path}.ts`, `${path}.tsx`].find(p => tree.has(p));
  };
  const names = new Set<string>(), folders = new Set<string>(), calls = new Map<string, string[]>();
  const packages = [...tree].flatMap(([path, text]) => (posix.basename(path) === 'package.json' ? /"name":\s*"([^"]+)"/u.exec(text)?.[1] ?? [] : []));
  for (const [path, text] of tree) if (counts(path) && !CODE.test(path)) for (const [word] of text.matchAll(WORD)) names.add(word);
  for (const path of product) {
    const to: string[] = [];
    // An import is a call from this file alone. Its text must not count as «named as a program» too: that would hide a file only an unreached file imports.
    const rest = tree.get(path)!.replace(IMPORT, (all, spec: string) => {
      const file = target(path, spec);
      if (file) { to.push(file); return ''; }
      if (/^[@~#]\//u.test(spec) || packages.some(name => spec.startsWith(`${name}/`))) names.add(`${stem(spec)}.js`); // a package of this repository, or another alias
      return all;
    });
    for (const m of rest.matchAll(NAMED)) names.add(posix.basename(m[1]!));
    for (const m of rest.matchAll(FOLDER)) folders.add(`${posix.join(posix.dirname(path), m[1]!).replace(/\/$/u, '')}/`);
    calls.set(path, to);
  }
  const entry = (p: string): boolean => /^(?:bin|\.github)\//u.test(p) || !p.includes('/') || BY_PLACE.test(p) || names.has(posix.basename(p))
    || [...folders].some(dir => p.startsWith(dir)) || ['.js', '.mjs', '.cjs'].some(end => names.has(stem(p) + end)) || tree.get(p)!.startsWith('#!') || tree.get(p)!.includes('import.meta.main');
  const reached = new Set(product.filter(entry)), todo = [...reached];
  for (let path = todo.pop(); path; path = todo.pop()) for (const to of calls.get(path)!) if (own.has(to) && !reached.has(to)) { reached.add(to); todo.push(to); }
  return product.filter(p => !reached.has(p) && !NOT_ASKED.test(p)).sort();
}

/** The same over one checkout. `files` = what git tracks there. */
export const uncalledIn = (root: string, files: readonly string[]): string[] => uncalledFiles(new Map(files.filter(counts).flatMap(path => {
  try { return [[path, readFileSync(join(root, path), 'utf8')] as const]; } catch (e) { if (['ENOENT', 'EISDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return []; throw e; }
})));

export const UNCALLED_FILE = 'main-uncalled.json';
/** `at` = when the night took that commit of main. */
export interface UncalledList { main: string; at: string; files: string[] }
export function writeUncalled(deskRoot: string, said: UncalledList): void {
  const path = join(deskRoot, UNCALLED_FILE), tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(said)); renameSync(tmp, path);
}
