/**
 * What `next build` refuses in the web page (apps/pwa) and nobody at the gate saw: there is no page build there. 12-31 00:14: a landed change put an
 * import above `'use client'` in EventRules.tsx, and main's pages did not build for half an hour. This reads the same files without building.
 *
 * Every rule was asked of the page's own Next.js (15.5.15, `output: 'export'`) with a small app and one fault at a time. Beside this file:
 * web-page-imports (a Node module below a page), web-page-exports (a second export of a page), page-imports-stay-small (the size of the type check).
 */
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, normalize } from 'node:path';
import ts from 'typescript';

export interface Fault { readonly file: string; readonly line: number; readonly why: string }
type Word = 'use client' | 'use server';
export interface Directives { readonly client: boolean; readonly server: boolean; readonly faults: readonly Fault[] }

const PAGE = 'apps/pwa/src/', APP = `${PAGE}app/`;
const parse = (file: string, text: string): ts.SourceFile => ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const lineOf = (sf: ts.SourceFile, node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

/** The word of a statement that is nothing but `'use client'` or `'use server'`. A text in a call, a template or an assignment is none. */
function wordOf(statement: ts.Statement): { readonly word: Word; readonly bare: boolean } | null {
  if (!ts.isExpressionStatement(statement)) return null;
  let inner = statement.expression;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  if (!ts.isStringLiteral(inner) || (inner.text !== 'use client' && inner.text !== 'use server')) return null;
  return { word: inner.text, bare: inner === statement.expression };
}

/** Which side a file is of, and each directive that does not stand where Next reads it. Comments may stand above it, and so may another directive. */
export function directives(file: string, text: string): Directives {
  if (!text.includes('use client') && !text.includes('use server')) return { client: false, server: false, faults: [] };
  // Nearly every file: the first token is the directive and the words stand nowhere else.
  const scanner = ts.createScanner(ts.ScriptTarget.ESNext, true, ts.LanguageVariant.Standard, text);
  if (scanner.scan() === ts.SyntaxKind.StringLiteral && scanner.getTokenValue() === 'use client' && text.lastIndexOf('use client') <= scanner.getTokenEnd() && !text.includes('use server') && !text.startsWith('#!')) {
    return { client: true, server: false, faults: [] };
  }
  const sf = parse(file, text), faults: Fault[] = [], top = new Set<Word>();
  const say = (node: ts.Node, why: string): void => { faults.push({ file, line: lineOf(sf, node), why }); };
  /** Reads one list of statements; the directives at its head are the ones that count. */
  const read = (list: readonly ts.Statement[], inFunction: boolean): Set<Word> => {
    const found = new Set<Word>();
    let head = true;
    for (const statement of list) {
      const said = wordOf(statement);
      if (!said) { if (!(ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression))) head = false; continue; }
      if (inFunction && said.word === 'use client') continue; // Next reads it at the top of a file only
      if (head && said.bare) { found.add(said.word); continue; }
      head = false;
      say(statement, `'${said.word}' ${said.bare ? 'stands below other code' : 'stands in parentheses'}, and Next.js refuses that: write it as the first statement of the ${inFunction ? 'function' : 'file'}, above every import${said.bare ? '' : ', without them'}.`);
    }
    return found;
  };
  for (const word of read(sf.statements, false)) top.add(word);
  const first = sf.statements[0];
  if (top.size === 2) say(first!, `the file says both 'use client' and 'use server': keep one of them, or make two files.`);
  if (top.has('use client') && text.startsWith('#!')) say(sf, `a '#!' line stands above 'use client', and the page build cannot read that: move the part for the command line into its own file.`);
  let server = top.has('use server');
  if (text.includes('use server')) {
    const visit = (node: ts.Node): void => { if (ts.isBlock(node) && ts.isFunctionLike(node.parent) && read(node.statements, true).has('use server')) server = true; ts.forEachChild(node, visit); };
    visit(sf);
  }
  return { client: top.has('use client'), server, faults };
}

const HTTP = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];
const SETTINGS = ['dynamic', 'dynamicParams', 'revalidate', 'fetchCache', 'runtime', 'preferredRegion', 'maxDuration', 'generateStaticParams'];
const HEAD = ['metadata', 'generateMetadata', 'viewport', 'generateViewport'];
const ALLOWED: Readonly<Record<string, ReadonlySet<string>>> = { layout: new Set(['default', ...HEAD, ...SETTINGS]), route: new Set([...HTTP, ...SETTINGS]) };
const KIND = /(?:^|\/)(page|layout|route|error|global-error)\.tsx?$/;

/** What Next refuses in the files whose name it knows. The second export of a page is seen by web-page-exports. `texts` = every such file. */
export function routeFaults(texts: ReadonlyMap<string, string>): Fault[] {
  const faults: Fault[] = [], places = new Map<string, string>();
  const exported = new Map([...texts].map(([file, text]) => [file, new Bun.Transpiler({ loader: 'tsx' }).scan(text.replace(/^#!.*/, '')).exports]));
  for (const [file, text] of texts) {
    const kind = KIND.exec(file)?.[1], names = exported.get(file)!, { client } = directives(file, text);
    if (!kind) continue;
    let sf: ts.SourceFile | undefined;
    const say = (why: string, name?: string): void => { const tree = (sf ??= parse(file, text)); faults.push({ file, line: name ? exportLine(tree, name) : 1, why }); };
    if ((kind === 'error' || kind === 'global-error') && !client) say(`Next.js takes this file only as a client part: write 'use client' as its first statement.`);
    if (kind !== 'route' && !names.includes('default')) say('the file has no default export: export its component as default.');
    for (const name of names) if (ALLOWED[kind] && !ALLOWED[kind].has(name)) say(`a ${kind} file may not export «${name}»: move it to its own file.`, name);
    if (kind !== 'page' && kind !== 'layout' && kind !== 'route') continue;
    if (client) for (const name of names) if (HEAD.includes(name) || name === 'generateStaticParams') say(`«${name}» cannot be exported beside 'use client': keep it in this file and move the client part into another one.`, name);
    if (names.includes('metadata') && names.includes('generateMetadata')) say('«metadata» and «generateMetadata» stand in one file: keep one of them.', 'metadata');
    const setting = (name: string): string | null => (names.includes(name) && !client ? valueOf((sf ??= parse(file, text)), name) : null);
    if (setting('dynamic') === 'force-dynamic') say(`the page is built as plain files with no server behind it, so «force-dynamic» is refused: take the line out and read the data in the browser.`, 'dynamic');
    if (setting('dynamicParams') === 'true') say('the page is built as plain files with no server behind it, so «dynamicParams = true» is refused: take the line out.', 'dynamicParams');
    if (kind === 'route' && names.includes('GET') && !['dynamic', 'revalidate', 'generateStaticParams'].some((name) => names.includes(name))) say(`a GET of the page is written once at build time: add «export const dynamic = 'force-static'».`, 'GET');
    if (kind === 'layout') continue;
    const at = dirname(file);
    if (kind === 'page' && /\/\[[^/]+\]/.test(at)) {
      const above = [...exported].some(([other, own]) => own.includes('generateStaticParams') && (other === file || (/\/layout\.tsx?$/.test(other) && `${at}/`.startsWith(`${dirname(other)}/`))));
      if (!above) say('an address with [a part of its own] needs «generateStaticParams» here or in a layout above, for every page is written at build time: export it.');
    }
    if (at.includes('/@')) continue; // two parts of one page, side by side
    const place = at.replace(/\/\([^/]+\)/g, ''), twin = places.get(place);
    if (twin) say(`the same address already belongs to ${twin}: keep one of them.`); else places.set(place, file);
  }
  return faults;
}

function exportLine(sf: ts.SourceFile, name: string): number {
  for (const statement of sf.statements) {
    if (ts.isVariableStatement(statement)) for (const one of statement.declarationList.declarations) if (ts.isIdentifier(one.name) && one.name.text === name) return lineOf(sf, one);
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === name) return lineOf(sf, statement);
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) for (const one of statement.exportClause.elements) if (one.name.text === name) return lineOf(sf, one);
  }
  return 1;
}

/** The plain value an exported setting has in the file; `null` when it is worked out. */
function valueOf(sf: ts.SourceFile, name: string): string | null {
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name: own, initializer } of statement.declarationList.declarations) {
      if (!ts.isIdentifier(own) || own.text !== name || !initializer) continue;
      const value = ts.isAsExpression(initializer) || ts.isSatisfiesExpression(initializer) ? initializer.expression : initializer;
      return ts.isStringLiteralLike(value) ? value.text : value.kind === ts.SyntaxKind.TrueKeyword ? 'true' : null;
    }
  }
  return null;
}

/** What only a client part may take, by module. `null` = nothing of it. Each name was refused by the page's own Next.js in a part without 'use client'. */
const CLIENT_ONLY = new Map<string, ReadonlySet<string> | null>([
  ['react', new Set(['Component', 'PureComponent', 'createContext', 'useActionState', 'useDeferredValue', 'useEffect', 'useImperativeHandle', 'useInsertionEffect', 'useLayoutEffect',
    'useOptimistic', 'useReducer', 'useRef', 'useState', 'useSyncExternalStore', 'useTransition'])],
  ['react-dom', new Set(['flushSync', 'unstable_batchedUpdates', 'useFormStatus', 'useFormState'])],
  ['next/navigation', new Set(['useRouter', 'usePathname', 'useSearchParams', 'useParams', 'useSelectedLayoutSegment', 'useSelectedLayoutSegments', 'useServerInsertedHTML', 'ServerInsertedHTMLContext'])],
  ['client-only', null], ['next/router', null], ['react-dom/client', null], ['react-dom/server', null],
]);
/** What a client part may not take. */
const SERVER_ONLY = new Map<string, ReadonlySet<string> | null>([['server-only', null], ['next/headers', null], ['next/cache', new Set(['revalidatePath', 'revalidateTag'])]]);

/** The names a file takes from each module and uses when it runs. Names used as types only, and unused ones, are dropped as the build drops them. */
function taken(file: string, text: string): Map<string, Set<string>> {
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX };
  const js = parse('a.js', ts.transpileModule(text, { compilerOptions: options, fileName: file }).outputText), out = new Map<string, Set<string>>();
  for (const statement of js.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const names = out.get(statement.moduleSpecifier.text) ?? new Set<string>(), named = statement.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) for (const one of named.elements) names.add((one.propertyName ?? one.name).text);
    out.set(statement.moduleSpecifier.text, names);
  }
  return out;
}

function importLine(sf: ts.SourceFile, from: string, name?: string): number {
  let line = 1;
  const visit = (node: ts.Node): void => {
    if (line > 1) return;
    if (ts.isStringLiteral(node) && node.text === from) {
      line = lineOf(sf, node);
      const named = ts.isImportDeclaration(node.parent) ? node.parent.importClause?.namedBindings : undefined;
      if (name && named && ts.isNamedImports(named)) for (const one of named.elements) if ((one.propertyName ?? one.name).text === name) line = lineOf(sf, one);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return line;
}

/** Where `next/dynamic` is told `ssr: false`. */
function ssrOff(sf: ts.SourceFile): number | null {
  let line: number | null = null;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText(sf) === 'ssr' && node.initializer.kind === ts.SyntaxKind.FalseKeyword) line ??= lineOf(sf, node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return line;
}

export interface Walk { readonly files: ReadonlySet<string>; readonly faults: readonly Fault[] }
const BUILTIN = new Set(builtinModules), transpilers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) };

/** Follows every import from the page files, as the build does: first as a server part, from the first 'use client' on as a client part.
 *  `known` = every file of the tree by its exact name, `packages` = what the page's own install brings. */
export function walkPages(entries: readonly string[], known: ReadonlySet<string>, packages: ReadonlySet<string>, read: (file: string) => string): Walk {
  const faults: Fault[] = [], files = new Set<string>(), said = new Set<string>(), queue = new Set(entries.map((file) => `server ${file}`));
  const texts = new Map<string, { readonly text: string; readonly own: Directives; readonly imports: readonly string[] }>();
  const say = (file: string, line: number, why: string): void => { const key = `${file}:${line} ${why}`; if (!said.has(key)) { said.add(key); faults.push({ file, line, why }); } };
  const open = (file: string) => {
    let one = texts.get(file);
    if (!one) {
      const text = read(file), code = /\.tsx?$/.test(file);
      one = { text, own: code ? directives(file, text) : { client: false, server: false, faults: [] }, imports: code ? transpilers[file.endsWith('x') ? 'tsx' : 'ts'].scanImports(text.replace(/^#!.*/, '')).map(({ path }) => path) : [] };
      texts.set(file, one);
    }
    return one;
  };
  const resolve = (from: string, path: string): string | null => {
    const base = normalize(path.startsWith('@/') ? join(PAGE, path.slice(2)) : join(dirname(from), path)), stem = base.replace(/\.js$/, '');
    return [...(stem === base ? [base] : [`${stem}.ts`, `${stem}.tsx`, base]), ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json', '/index.ts', '/index.tsx', '/index.js'].map((end) => base + end)].find((file) => known.has(file)) ?? null;
  };
  for (const step of queue) {
    const file = step.slice(step.indexOf(' ') + 1), { text, own, imports } = open(file), client = own.client || step.startsWith('client ');
    files.add(file);
    if (own.server) say(file, 1, `the page is built as plain files with no server behind it, so 'use server' is refused: ask the Elanous server through its API.`);
    const rules = client ? SERVER_ONLY : CLIENT_ONLY;
    if (imports.some((path) => rules.has(path))) {
      const names = [...rules].some(([path, some]) => some && imports.includes(path)) ? taken(file, text) : new Map<string, Set<string>>();
      for (const path of new Set(imports)) {
        const some = rules.get(path);
        if (some === undefined) continue;
        for (const name of some === null ? [path] : [...(names.get(path) ?? [])].filter((one) => some.has(one))) {
          say(file, importLine(parse(file, text), path, name), client
            ? `«${name}» works on a server only, and this is a client part: take it out, or move it to a part without 'use client'.`
            : `«${name}» works in the browser only, and the page takes this file as a server part: write 'use client' as its first statement.`);
        }
      }
    }
    if (!client && imports.includes('next/dynamic')) { const line = ssrOff(parse(file, text)); if (line) say(file, line, `«ssr: false» is refused in a server part: write 'use client' as the first statement of the file.`); }
    for (const written of imports) {
      const path = written.replace(/[?#].*$/, '').replace(/^!+/, '');
      if (path.startsWith('.') || path.startsWith('@/')) {
        const next = resolve(file, path);
        if (next) queue.add(`${client ? 'client' : 'server'} ${next}`);
        else say(file, importLine(parse(file, text), written), `there is no file «${path}», with exactly these letters, in the tree: add it or correct the import.`);
      } else if (!path.includes(':') && !BUILTIN.has(path)) { // a Node module is web-page-imports' own finding
        const name = path.split('/').slice(0, path.startsWith('@') ? 2 : 1).join('/');
        if (!packages.has(name)) say(file, importLine(parse(file, text), written), `the package «${name}» is not installed with the page: add it to apps/pwa/package.json and its bun.lock.`);
      }
    }
  }
  return { files, faults };
}

const TEST_FILE = /\.(test|spec)\.tsx?$|^apps\/pwa\/src\/test-devices\//;
const ENTRY = /\/(page|layout|template|error|not-found|loading|default|global-error)\.tsx?$/;

/** Everything of the tree at `root` that would stop its page build. */
export function pageBuildFaults(root: string): Walk {
  const listed = Bun.spawnSync(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root });
  if (listed.exitCode !== 0) throw new Error(`git ls-files: ${listed.stderr.toString().slice(0, 200)}`);
  const known = new Set(listed.stdout.toString().split('\0').filter(Boolean));
  const read = (file: string): string => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : '');
  const own = [...known].filter((file) => file.startsWith(PAGE) && /\.tsx?$/.test(file) && !TEST_FILE.test(file) && existsSync(join(root, file)));
  const app = own.filter((file) => file.startsWith(APP));
  const lock = readFileSync(join(root, 'apps/pwa/bun.lock'), 'utf8'), packages = new Set([...lock.slice(lock.indexOf('"packages"')).matchAll(/^ {4}"((?:@[^/"]+\/)?[^/"]+)": \[/gm)].map((row) => row[1]!));
  const walk = walkPages(app.filter((file) => ENTRY.test(file)), known, packages, read), texts = new Map(app.filter((file) => KIND.test(file)).map((file) => [file, read(file)]));
  const placed = [...new Set([...own, ...walk.files])].filter((file) => /\.tsx?$/.test(file)).flatMap((file) => directives(file, read(file)).faults);
  return { files: walk.files, faults: [...placed, ...routeFaults(texts), ...walk.faults] };
}

export const said = (faults: readonly Fault[]): string[] => faults.map(({ file, line, why }) => `${file}:${line} ${why}`);
