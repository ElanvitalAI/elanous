import { expect, test } from 'bun:test';
import { checkParts, landedReversePatch, lockedHash, makePieces, measurePiece, type LockedCell } from './green-measure.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function cell(name: string): LockedCell {
  const x: LockedCell = { cell: name, rows: [['R', 'Claim']], parts: [{ row: 'R', part: 'P', kind: 'promise', event: 'event', expect: 'expect' }], written_by: 'writer', second_reader: 'reader', at: 'now', sha256: '' };
  return { ...x, sha256: lockedHash(x) };
}
test('first row wins, invalid rows are named and shared files stay together up to the size of a piece', () => {
  const a = cell('a'), b = cell('b'), c = cell('c'), invalid = { ...cell('bad'), sha256: 'wrong' };
  const got = makePieces(['a', 'b', 'c', 'bad', 'absent'], [a, b, c, invalid, cell('bad')], { a: ['one'], b: ['two'], c: ['one', 'two'] }, 3);
  expect(got.pieces.map(p => p.map(x => x.cell))).toEqual([['a', 'c', 'b']]);
  expect(makePieces(['a', 'b', 'c'], [a, b, c], { a: ['one'], b: ['two'], c: ['one', 'two'] }, 2).pieces.map(p => p.map(x => x.cell))).toEqual([['a', 'c'], ['b']]);
  expect(got.omitted).toEqual([{ cell: 'bad', reason: 'locked hash mismatch' }, { cell: 'absent', reason: 'missing locked row' }]);
  expect(makePieces(['a'], [a], {}, 2).omitted).toEqual([{ cell: 'a', reason: 'product files unknown' }]);
});
test('a changed contract selects its first seal rather than the old contract', () => {
  const old = cell('a'), newer = { ...old, rows: [['R', 'New claim']] as [string, string][], sha256: '' };
  newer.sha256 = lockedHash(newer);
  const altered = { ...newer, parts: [{ ...newer.parts[0]!, part: 'shortened' }], sha256: '' };
  altered.sha256 = lockedHash(altered);
  const got = makePieces(['a'], [old, newer, altered], { a: ['one'] });
  expect(got.pieces[0]?.[0]).toEqual(newer);
  // The text changed once more and no list of it is sealed: the old lists do not count. A text that came back has its own first seal.
  const again = makePieces(['a'], [old, newer], { a: ['one'] }, 5, 60, { a: [['R', 'A third claim']] });
  expect([again.pieces, again.omitted]).toEqual([[], [{ cell: 'a', reason: 'missing locked row' }]]);
  expect(makePieces(['a'], [old, newer], { a: ['one'] }, 5, 60, { a: old.rows }).pieces[0]?.[0]).toEqual(old);
});
test('a piece is cut by its promises, and a cell with more of them than a piece holds stands alone', () => {
  const many = (name: string, n: number): LockedCell => { const x = { ...cell(name), parts: Array.from({ length: n }, (_, i) => ({ ...cell(name).parts[0]!, part: `P${i}` })), sha256: '' }; return { ...x, sha256: lockedHash(x) }; };
  const list = [many('a', 40), many('b', 15), many('c', 90), many('d', 10), many('e', 50)], names = list.map(c => c.cell);
  const cut = (files: Record<string, string[]>) => makePieces(names, list, files, 20, 60).pieces.map(p => p.map(c => c.cell));
  expect(cut(Object.fromEntries(names.map(n => [n, [n]])))).toEqual([['a', 'b'], ['c'], ['d', 'e']]);
  expect(cut(Object.fromEntries(names.map(n => [n, ['shared']])))).toEqual([['a', 'b'], ['c'], ['d', 'e']]);
});
test('every locked part appears exactly once and only promises can be measured', () => {
  const a = cell('a'), proposal = { cell: 'a', row: 'R', text: 'Claim', scene: 'fleet/a', parts: [{ text: 'P', patch: 'patch' }] };
  expect(checkParts([a], [proposal], [])).toEqual([]);
  const stored = [{ cell: 'a', row: 'R', part: 'P', without: 'red' }];
  expect(checkParts([a], [], [], stored)).toEqual([]);
  expect(checkParts([a], [proposal], [], stored)).toContain('duplicate part a R P');
  expect(checkParts([a], [], [])).toContain('missing part a R P (promise)');
  expect(checkParts([a], [proposal], [{ cell: 'a', row: 'R', part: 'P', reason: 'not found' }])).toContain('duplicate part a R P');
  expect(checkParts([a], [{ ...proposal, parts: [{ text: 'Q', patch: 'patch' }] }], []).join(' ')).toContain('extra part a R Q');
  expect(checkParts([{ ...a, parts: [{ ...a.parts[0]!, kind: 'incident' }] }], [proposal], []).join(' ')).toContain('not a promise a R P');
});

test('landed reverse patch is product-only and must apply to the base', () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-reverse-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src/a.ts'), 'old\n'); git('add', '.'); git('commit', '-qm', 'base');
    const before = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'src/a.ts'), 'new\n'); writeFileSync(join(root, 'src/a.test.ts'), 'test\n'); git('add', '.'); git('commit', '-qm', 'landed');
    const landed = git('rev-parse', 'HEAD'), patch = landedReversePatch(root, landed, landed);
    expect(patch).toContain('src/a.ts'); expect(patch).not.toContain('src/a.test.ts');
    expect(landedReversePatch(root, before, landed)).toBeNull();
    writeFileSync(join(root, 'src/a.ts'), 'different\n'); git('add', '.'); git('commit', '-qm', 'later');
    expect(landedReversePatch(root, git('rev-parse', 'HEAD'), landed)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('captain measurement takes only the cell with a real red trial', () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-measure-')), repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); writeFileSync(join(repo, 'src/a.ts'), 'one\n'); git('add', '.'); git('commit', '-qm', 'base');
    const patch = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-one\n+two\n';
    const locked = [cell('a'), cell('b')];
    const proposals = locked.map(c => ({ cell: c.cell, row: 'R', text: 'Claim', scene: `fleet/${c.cell}`, parts: [{ text: 'P', patch }] }));
    const got = measurePiece({ repo, stateRoot: join(root, 'state'), commit: git('rev-parse', 'HEAD'), locked, proposals, missing: [] }, {
      hashes: () => ({ sceneFiles: { scene: 's' }, productFiles: { 'src/a.ts': 'p' } }),
      run: (_dir, scene, seeds) => ({ status: seeds.length === 5 ? 'green' : scene === 'fleet/a' ? 'red' : 'error', firstRedLine: 'killed or red', runId: 'run', numbers: {} }),
    });
    expect(got.whole).toEqual(['a']);
    expect(got.results.map(x => x.record.without)).toEqual(['red', 'not measured']);
    expect(got.left.map(x => x.cell)).toEqual(['b']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
