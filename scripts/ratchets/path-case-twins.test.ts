// PATH-CASE-TWINS — runs on every land through the ratchet preflight (scripts/ratchets/*.test.ts).
// 12-23 13:14: two pack files whose names differ only in case landed. Linux has both. A Mac keeps one, so a scene was gone there and every
// checkout stayed changed, which an install of the next version has to save away first.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { sceneModule } from '../../src/kit/requirement-judge/sim-evidence-scenes.js';

/** `git ls-files -s` lines. Twins with the same content count too: 12-27 one such pair made a Mac refuse to write the whole tree, and the fleet placed nothing for 30 minutes. */
export function caseTwins(lines: readonly string[]): string[][] {
  const by = new Map<string, { path: string; blob: string }[]>();
  for (const line of lines) {
    const tab = line.indexOf('\t'), meta = line.slice(0, tab), path = line.slice(tab + 1), key = path.normalize('NFC').toLowerCase();
    by.set(key, [...(by.get(key) ?? []), { path, blob: meta.split(' ')[1]! }]);
  }
  return [...by.values()].filter(group => group.length > 1).map(group => group.map(f => f.path));
}

test('no two tracked files have names that differ only in case', () => {
  const line = (blob: string, path: string) => `100644 ${blob} 0\t${path}`;
  expect(caseTwins([line('1', 'a/B.yaml'), line('2', 'a/b.yaml'), line('3', 'C.md'), line('3', 'c.md'), line('4', 'd.ts'), line('5', 'e\tone'), line('6', 'e\ttwo')])).toEqual([['a/B.yaml', 'a/b.yaml'], ['C.md', 'c.md']]);
  const listed = spawnSync('git', ['ls-files', '-s', '-z'], { cwd: import.meta.dir + '/../..', encoding: 'utf8', maxBuffer: Infinity });
  expect(listed.status).toBe(0);
  const files = listed.stdout.split('\0').filter(Boolean);
  expect(files.some(line => line.endsWith('\tpackage.json'))).toBe(true);
  expect(caseTwins(files), 'Rename one of each pair: a Mac or Windows checkout has room for one').toEqual([]);
  expect(files.some(line => line.endsWith('\tsrc/ux-sim/sim-world/desktop/wingrid-results-parts-table.ts'))).toBe(true);
  expect(files.some(line => line.endsWith('\tsrc/ux-sim/sim-world/desktop/WINGRID-RESULTS-ONE-TABLE.ts'))).toBe(false);
});

test('both scenes of the 12-23 pair are in the world the kernel loads', () => {
  for (const id of ['GOAL-LAND-REPAIR-48952-PROOF', 'GOAL-REPAIR-48544-PROOF'])
    expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
});
