import { lstatSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { testCatchesBreak, type ChangedLine } from './test-catches-break.js';

// This is an opt-in review tool for trusted repository tests, not an OS sandbox.
export function runTestBreakCli(options: { cwd?: string; changed?: string[]; test?: string[] }): number {
  const root = resolve(options.cwd ?? process.cwd());
  function contained(path: string): boolean {
    if (isAbsolute(path)) return false;
    const rel = relative(root, resolve(root, path));
    if (!rel || rel === '..' || rel.startsWith('..' + sep)) return false;
    let current = root;
    try {
      for (const part of rel.split(sep)) {
        current = resolve(current, part);
        if (lstatSync(current).isSymbolicLink()) return false;
      }
      return lstatSync(current).isFile();
    } catch { return false; }
  }
  const changed: ChangedLine[] = [];
  for (const item of options.changed ?? []) {
    const colon = item.lastIndexOf(':');
    const path = item.slice(0, colon), line = Number(item.slice(colon + 1));
    if (colon < 1 || !contained(path) || !Number.isSafeInteger(line) || line < 1) {
      console.error('test-break: --changed must be an existing in-tree file:line'); return 2;
    }
    changed.push({ path, line });
  }
  const tests = options.test ?? [];
  if (!changed.length || !tests.length || new Set(tests).size !== tests.length ||
      tests.some(path => !/\.test\.[cm]?[jt]sx?$/u.test(path) || !contained(path))) {
    console.error('test-break: provide changed lines and unique in-tree *.test.* files'); return 2;
  }
  let result;
  try {
    result = testCatchesBreak(root, changed, tests.map(path => ({
      name: path, argv: [process.execPath, 'test', './' + path],
    })), 120_000);
  } catch {
    console.error('test-break: could not clean the disposable copy');
    return 2;
  }
  console.log(JSON.stringify({ ...result, interpretation: 'emptyTests survived only the observed caught mutations; not proof of an empty test' }));
  return result.status === 'inconclusive' ? 2 : result.emptyTests.length ? 1 : 0;
}
