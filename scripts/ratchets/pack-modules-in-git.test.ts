// PACK-NAMES-A-FILE-OF-GIT: a Mac finds a file whatever the capital letters are, git and Linux do not. On 12-30 a pack named `…D794-…` where the file is `…d794-…`,
// and the grid prepared no cell for 8 hours. The names are held against the list of git, not against the disk.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const root = resolve(import.meta.dir, '../..');

/** The rows whose file git does not have under exactly this name. */
export function strayModules(packs: readonly { readonly file: string; readonly text: string }[], tracked: ReadonlySet<string>): string[] {
  return packs.flatMap(({ file, text }) => ((parse(text) as { scenarios?: { id?: string; module?: string }[] } | null)?.scenarios ?? [])
    .flatMap(row => typeof row.module === 'string' && !tracked.has(row.module) ? [`${file}: ${row.id} names ${row.module}`] : []));
}

test('every scene file that a pack names is in git with exactly this spelling', () => {
  const said = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: root });
  if (!said.success) throw new Error(`git ls-files: ${said.stderr}`);
  const tracked = said.stdout.toString().split('\0').filter(Boolean), packs = tracked.filter(f => f.startsWith('src/ux-sim/worlds/') && f.endsWith('.yaml'));
  expect(packs.length).toBeGreaterThan(1_000);
  expect(strayModules(packs.map(file => ({ file, text: readFileSync(join(root, file), 'utf8') })), new Set(tracked))).toEqual([]);
}, 120_000);

test('one wrong capital letter is seen', () => {
  const pack = { file: 'a.yaml', text: 'scenarios:\n  - { id: LAMP, module: src/lamp-B.ts }\n' };
  expect(strayModules([pack], new Set(['src/lamp-b.ts']))).toEqual(['a.yaml: LAMP names src/lamp-B.ts']);
  expect(strayModules([pack], new Set(['src/lamp-B.ts']))).toEqual([]);
});
