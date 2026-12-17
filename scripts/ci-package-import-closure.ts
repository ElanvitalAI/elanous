import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { runGitCommand } from '../src/git-fs/runner.js';

function tracked(root: string): string[] {
  const result = runGitCommand(root, ['ls-files', '-z'], { maxBuffer: Infinity });
  if (result.status !== 0 || !result.stdout) throw new Error(result.stderr || 'Cannot enumerate package sources');
  return result.stdout.split('\0').filter(Boolean);
}

function matcher(pattern: string) {
  if (pattern.endsWith('/')) return (file: string) => file.startsWith(pattern);
  if (!/[*?[{]/.test(pattern)) return (file: string) => file === pattern;
  const glob = new Bun.Glob(pattern);
  return (file: string) => glob.match(file);
}

/** Node's resolution order for a relative specifier (exact file → .js · .json · .node → directory /index.*) ⊕ the TS sources this
 *  package ships (.ts · .tsx · .mjs · .cjs) — #47628 r1: a bare `require('./config')` that Node answers with config.json was missed. */
const NODE_EXTENSIONS = ['.js', '.json', '.node'];
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mjs', '.cjs'];
export function importCandidates(from: string, spec: string): string[] {
  const path = posix.join(posix.dirname(from), spec);
  if (path.endsWith('.js')) { const base = path.slice(0, -3); return [base + '.ts', base + '.tsx', path]; }
  const ext = [...NODE_EXTENSIONS, ...SOURCE_EXTENSIONS];
  return [path, ...ext.map(e => path + e), ...ext.map(e => path + '/index' + e)];
}

function resolveImport(files: Set<string>, from: string, spec: string) {
  return importCandidates(from, spec).find(candidate => files.has(candidate));
}

/** PKG-IMPORT-CLOSURE-RELATIVE-FAILOPEN-FU (#46857 post-land review): a relative import / require that resolves to no tracked file is
 *  not always the compiler's — one that climbs out of the package root, or lands on a file that exists on disk but is not tracked
 *  (so never packed), loads fine here and is missing from the package. Named (RED) · a target that exists nowhere stays the compiler's. */
export function unpackableRelative(root: string, from: string, spec: string): string | null {
  const joined = posix.normalize(posix.join(posix.dirname(from), spec));
  if (joined === '..' || joined.startsWith('../')) return `${joined} (outside the package root)`;
  const onDisk = importCandidates(from, spec).find(candidate => { try { return existsSync(join(root, candidate)) && statSync(join(root, candidate)).isFile(); } catch { return false; } });
  return onDisk ? `${onDisk} (untracked — never packed)` : null;
}

/** As in the release audit, unresolved paths belong to the compiler. Follow even
 * omitted modules so the first RED names their missing dependencies too. */
export function packageImportClosure(root: string, paths = tracked(root)): string[] {
  const { files: patterns } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { files: string[] };
  const include = patterns.filter(p => !p.startsWith('!')).map(matcher);
  const exclude = patterns.filter(p => p.startsWith('!')).map(p => matcher(p.slice(1)));
  const files = new Set(paths);
  const packed = new Set(paths.filter(f => include.some(m => m(f)) && !exclude.some(m => m(f))));
  const source = (f: string) => /\.(tsx?|m?js)$/.test(f) && !f.startsWith('src/ux-sim/');
  const pending = paths.filter(f => (f.startsWith('src/') || f.startsWith('bin/')) && source(f) && packed.has(f) && !/\.test\.|__snapshots__/.test(f));
  const seen = new Set<string>();
  const missing = new Map<string, string>();
  const ts = new Bun.Transpiler({ loader: 'ts' });
  const tsx = new Bun.Transpiler({ loader: 'tsx' });
  while (pending.length) {
    const from = pending.pop()!;
    if (seen.has(from)) continue;
    seen.add(from);
    const scanner = from.endsWith('.tsx') ? tsx : ts;
    // Bun elides explicit type declarations. The package also ships TS sources.
    const code = readFileSync(join(root, from), 'utf8').replace(/^#!.*/, '')
      .replace(/\b(import|export)\s+type\s+(?=[{*]|[\w$]+\s+from\b)/g, '$1 ');
    let imports;
    // Bun's fast scanImports omits require.resolve. Use the full parser on
    // potential CommonJS sites so comments and strings still stay inert.
    try {
      imports = scanner.scanImports(code);
      if (code.includes('require')) imports.push(...scanner.scan(code).imports.filter(edge => edge.kind === 'require-resolve'));
    } catch (error) { throw new Error(`Cannot scan ${from}`, { cause: error }); }
    for (const { kind, path } of imports) {
      if ((kind !== 'import-statement' && kind !== 'dynamic-import' && kind !== 'require-call' && kind !== 'require-resolve') || !/^\.\.?\//.test(path)) continue;
      const target = resolveImport(files, from, path);
      if (!target) {
        const gap = unpackableRelative(root, from, path);
        if (gap && !missing.has(gap)) missing.set(gap, from);
        continue;
      }
      if (!packed.has(target) && !missing.has(target)) missing.set(target, from);
      if (source(target)) pending.push(target);
    }
  }
  return [...missing].map(([file, from]) => file + ' <- ' + from).sort();
}

if (import.meta.main) {
  const missing = packageImportClosure(process.cwd());
  if (missing.length) {
    console.error('Missing from package.json files:\n' + missing.join('\n'));
    process.exitCode = 1;
  }
}
