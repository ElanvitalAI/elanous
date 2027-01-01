// WINDOWS-CAN-MAKE-EVERY-FILE: twice on 12-31 a test wrote `C:\Users\u\proj/STATE.md` into the tree and it landed (#64520, #64508). Windows cannot make such a
// file, so a checkout or a build there fails. The names are read from git, not from the disk.
import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');

/** A path that Windows cannot make: a forbidden sign, a control sign, a part that ends with a dot or a space, or a device name. */
export const strangeOnWindows = (path: string): boolean => path.split('/').some(part =>
  /[\\:*?"<>|\u0000-\u001f]|[. ]$/u.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));

test('Windows can make every file of the repository', () => {
  const said = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: root });
  if (!said.success) throw new Error(`git ls-files: ${said.stderr}`);
  const files = said.stdout.toString().split('\0').filter(Boolean);
  expect(files.length).toBeGreaterThan(1_000);
  expect(files.filter(strangeOnWindows)).toEqual([]);
}, 60_000);

test('the name that landed twice is seen, ordinary names are not', () => {
  for (const bad of ['C:\\Users\\u\\proj/STATE.md', 'src/what?.ts', 'docs/aux.md', 'docs/end.', 'a/NUL']) expect(strangeOnWindows(bad)).toBe(true);
  for (const good of ['src/a.ts', '.github/x.yml', 'apps/[id]/page.tsx', 'docs/한글 이름.md', 'src/console.ts']) expect(strangeOnWindows(good)).toBe(false);
});
