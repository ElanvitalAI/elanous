// DESKTOP-CARRIES-NO-GRID — the desktop app shares src/ with headquarters, and a bundler takes every file a shared file can import, a lazy
// import() too. On 12-24 one such line in the fleet conductor brought the grid and the whole sim command into the app, and its build stopped
// at the Discord voice part. No check before landing builds the app, so this walk from main.ts stands with the ratchets that run for every PR.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

const repo = resolve(import.meta.dir, '../..'), entry = 'apps/desktop/src/main.ts';
/** Headquarters only: the grid, the conductor's way to it, and the command that runs simulations. */
const HEADQUARTERS = [/^src\/kit\/grid\//, /^src\/kit\/fleet-conductor\/lend-(chunk|main)/, /^src\/cli\/(sim-cli|fleet-union-cli)\.ts$/];

/** Every file the app can import, with the file that asks for it first. */
function reached(root: string): Map<string, string | null> {
  const ts = new Bun.Transpiler({ loader: 'ts' }), tsx = new Bun.Transpiler({ loader: 'tsx' });
  const from = new Map<string, string | null>([[entry, null]]), queue = [entry];
  for (let file = queue.shift(); file; file = queue.shift()) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const { path } of (file.endsWith('x') ? tsx : ts).scanImports(readFileSync(join(root, file), 'utf8').replace(/^#!.*/u, ''))) {
      if (!path.startsWith('.')) continue;
      const base = resolve(root, dirname(file), path), stem = base.replace(/\.js$/, '');
      const hit = [`${stem}.ts`, `${stem}.tsx`, join(base, 'index.ts')].find(existsSync);
      const next = hit && relative(root, hit).split(sep).join('/');
      if (next && !from.has(next)) { from.set(next, file); queue.push(next); }
    }
  }
  return from;
}
function headquartersFiles(root: string): string[] {
  const from = reached(root);
  return [...from.keys()].filter(f => HEADQUARTERS.some(r => r.test(f))).map(f => {
    const way: string[] = []; for (let at: string | null | undefined = f; at; at = from.get(at)) way.unshift(at);
    return way.join(' -> ');
  });
}

test('the desktop app cannot import the grid or the sim command', () => {
  expect(reached(repo).size).toBeGreaterThan(1000);   // a walk that stopped early would find nothing and look green
  expect(headquartersFiles(repo)).toEqual([]);
}, 60_000);

test('a lazy import counts, and the answer names the way', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-no-grid-'));
  try {
    const put = (file: string, text: string): void => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
    put(entry, "import { shared } from '../../../src/shared.js'; shared();");
    put('src/shared.ts', "export const shared = async () => (await import('./kit/grid/envelope.js')).x;");
    put('src/kit/grid/envelope.ts', 'export const x = 1;');
    expect(headquartersFiles(root)).toEqual([`${entry} -> src/shared.ts -> src/kit/grid/envelope.ts`]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
