import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askClashRepairs, CLASH, clashWithMain } from './clash-before-boarding.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function place() {
  const repo = mkdtempSync(join(tmpdir(), 'clash-')); dirs.push(repo);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const g = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8', env }).stdout.trim();
  g('init', '-q', '-b', 'main');
  const commit = (file: string, text: string) => { writeFileSync(join(repo, file), text); g('add', '-A'); g('commit', '-q', '-m', file); return g('rev-parse', 'HEAD'); };
  const base = commit('one.txt', 'a\n');
  const from = (file: string, text: string) => { g('checkout', '-q', '--detach', base); return commit(file, text); };
  const mainIs = (sha: string) => g('update-ref', 'refs/remotes/origin/main', sha);
  return { paths: { repo, stateRoot: repo }, base, from, mainIs };
}

test('only a real clash with today\'s main is one, and its files are named', () => {
  const p = place(), head = p.from('one.txt', 'mine\n'), theirs = p.from('one.txt', 'theirs\n'), beside = p.from('two.txt', 'b\n');
  expect(clashWithMain(p.paths, 7, head)).toBeNull();   // no main is known here
  p.mainIs(beside); expect(clashWithMain(p.paths, 7, head)).toBeNull();
  p.mainIs(theirs); expect(clashWithMain(p.paths, 7, head)).toEqual(['one.txt']);
  expect(clashWithMain(p.paths, 7, 'f'.repeat(40))).toBeNull();   // git cannot say
});

test('repair is asked for so many at a time, in the given order, once per head, and an old ask gives its turn on', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clash-')); dirs.push(root);
  const asked: number[] = [], of = (pr: number, digit = 'a') => ({ pr, head: digit.repeat(40), cls: CLASH, core: ['x'] }), hour = 3_600_000;
  const ask = (rows: ReturnType<typeof of>[], at: number, broken = false) => askClashRepairs(root, rows, { open: 2, hours: 6 }, at, () => {}, (async (r: { pr: number }) => { asked.push(r.pr); if (broken) throw Error('no inbox'); return { goalId: 'G' }; }) as never);
  await ask([of(3), of(1), of(2)], 0); expect(asked).toEqual([3, 1]);
  await ask([of(2), of(3)], hour); expect(asked).toEqual([3, 1]);
  await ask([of(3, 'b'), of(2)], hour); expect(asked).toEqual([3, 1, 3]);   // a new head that clashes again is a new ask, and the places stay two
  await ask([of(3, 'b'), of(2)], 7 * hour); expect(asked).toEqual([3, 1, 3, 2]);   // the same head is not asked twice, and stands in nobody's way
  await ask([of(4)], 20 * hour, true); expect(asked).toEqual([3, 1, 3, 2, 4]);   // an inbox that fails stops no train
  await ask([of(4)], 21 * hour); expect(asked).toHaveLength(5);   // not at once
  await ask([of(4)], 27 * hour); expect(asked).toEqual([3, 1, 3, 2, 4, 4]);   // the ask that failed is made again
  await ask([of(4)], 34 * hour); expect(asked).toHaveLength(6);   // and the one that went through is not
  writeFileSync(join(root, 'land-graph', 'train', 'clash-repairs.json'), '{'); await ask([of(5)], 40 * hour); expect(asked).toHaveLength(6);
});
