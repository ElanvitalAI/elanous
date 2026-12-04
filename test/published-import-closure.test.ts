// PUBLISHED-IMPORT-CLOSURE (ELANOUS-BROWSER-EXT-COMPANION packaging P0 · 0.4.5) — an installed package crashed with
// `Cannot find module '../../apps/desktop/src/browser-agent-actions.js'`: src/browser-companion/hub.ts imported a file
// that package.json `files` never ships. Unit tests run from the repo, where every file exists, so they cannot see it.
// Guard: walk every relative import (static, `import('…')` and `require('…')` with a literal path) from the published
// entry points (bin/elanous.mjs · bin/elanous.cjs) and require each reached file to be in the real packed file list
// (`bun pm pack --dry-run` — the package manager's own reading of `files`, not a copy of its rules).
// Second rule: nothing under src/ (outside the dev-only ux-sim tree) imports apps/desktop — the desktop app is never
// packaged; code both sides need lives in src/ (e.g. src/browser-shared/) and apps/desktop imports it from there.
import { expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';

setDefaultTimeout(120_000);

const root = resolve(import.meta.dir, '..');
const ENTRIES = ['bin/elanous.mjs', 'bin/elanous.cjs'];
const IMPORT_RE = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"\n]+)['"]/g;
const CODE_RE = /\.(?:m|c)?[jt]sx?$/;

function packedFiles(): Set<string> {
  const result = spawnSync(process.execPath, ['pm', 'pack', '--dry-run', '--ignore-scripts'], { cwd: root, encoding: 'utf8' });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const files = new Set<string>();
  for (const line of result.stdout.split('\n')) {
    const path = /^packed\s+\S+\s+(\S+)$/.exec(line)?.[1];
    if (path) files.add(path);
  }
  return files;
}

function isFile(path: string): boolean {
  try { return statSync(join(root, path)).isFile(); } catch { return false; }
}

// Same resolution the runtime uses for our sources: `.js` written in imports maps to the `.ts`/`.tsx` on disk.
function resolveImport(from: string, spec: string): string | null {
  const target = normalize(join(dirname(from), spec));
  const candidates = [target];
  for (const [js, ts] of [['.js', '.ts'], ['.js', '.tsx'], ['.mjs', '.mts'], ['.jsx', '.tsx']] as const) {
    if (target.endsWith(js)) candidates.push(target.slice(0, -js.length) + ts);
  }
  candidates.push(`${target}.ts`, `${target}.tsx`, join(target, 'index.ts'), join(target, 'index.js'));
  return candidates.find(isFile) ?? null;
}

// Literal paths only: a template or computed import cannot be followed statically, and a regex hit inside a string that
// does not resolve to a file is not an import — both are skipped rather than guessed.
function reachableFromEntries(): Map<string, string> {
  const reachedFrom = new Map<string, string>();
  const stack: Array<[file: string, parent: string]> = ENTRIES.map((entry) => [entry, '(entry)']);
  while (stack.length > 0) {
    const [file, parent] = stack.pop()!;
    if (reachedFrom.has(file)) continue;
    reachedFrom.set(file, parent);
    if (!CODE_RE.test(file)) continue;
    const text = readFileSync(join(root, file), 'utf8');
    for (const match of text.matchAll(IMPORT_RE)) {
      const target = resolveImport(file, match[1]!);
      if (target && !reachedFrom.has(target)) stack.push([target, file]);
    }
  }
  return reachedFrom;
}

test('every file reachable from the published entry points is in the packed package', () => {
  const packed = packedFiles();
  for (const entry of ENTRIES) expect(packed.has(entry)).toBe(true);
  const reached = reachableFromEntries();
  expect(reached.size).toBeGreaterThan(1000);
  // The hub that crashed in the installed package must be inside the walk, or this guard proves nothing for it.
  expect(reached.has('src/browser-companion/hub.ts')).toBe(true);
  const missing = [...reached].filter(([file]) => !packed.has(file)).map(([file, from]) => `${file}  ← imported by ${from}`);
  expect(missing).toEqual([]);
  expect(reached.has('src/browser-shared/browser-agent-actions.ts')).toBe(true);
});

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    const path = join(dir, name);
    if (statSync(join(root, path)).isDirectory()) sourceFiles(path, out);
    else if (CODE_RE.test(name) && !/\.test\.[^/]+$/.test(name)) out.push(path);
  }
  return out;
}

test('nothing under src/ imports the unpackaged desktop app (apps/desktop)', () => {
  expect(existsSync(join(root, 'apps/desktop'))).toBe(true);
  const offenders: string[] = [];
  for (const file of sourceFiles('src')) {
    if (file.startsWith('src/ux-sim/')) continue; // dev-only simulations, never loaded by the published CLI
    const text = readFileSync(join(root, file), 'utf8');
    for (const match of text.matchAll(IMPORT_RE)) {
      const target = relative(root, resolve(root, dirname(file), match[1]!));
      if (target.startsWith('apps/desktop/')) offenders.push(`${file} → ${match[1]}`);
    }
  }
  expect(offenders).toEqual([]);
});
