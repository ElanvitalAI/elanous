import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { checkParts, lockedHash, makePieces, measurePiece, recheckPiece, type LockedCell } from '../../../kit/grid/green-measure.js';
import { sceneRunner } from '../../../kit/undo-records/measure.js';
import type { SimWorldScenario } from '../types.js';

export const patch = `diff --git a/src/kit/grid/evidence.ts b/src/kit/grid/evidence.ts
--- a/src/kit/grid/evidence.ts
+++ b/src/kit/grid/evidence.ts
@@ -48,6 +48,6 @@
       const actual = r.stdout.split(/\\r?\\n/u)[Number(m[2]) - 1]?.trim();
       const after = by.slice(m.index! + m[0].length, places[i + 1]?.index ?? by.length);
       if (!actual || actual.length < policy().min_line_chars || !holds(after, actual)) return \`quote does not match \${place}; there: \${JSON.stringify(actual ?? '(no line)')}\`;
     }
-    return null;
+    return 'no evidence';
   }
   const hash = /(?:^|\\s)([0-9a-f]{40})(?:\\s|$)/u.exec(by)?.[1];
`;
const cell = (name: string): LockedCell => {
  const value: LockedCell = { cell: name, rows: [['R', 'A quoted fact is accepted']], parts: [{ row: 'R', part: 'P', kind: 'promise', event: 'quote', expect: 'accepted' }], written_by: 'writer', second_reader: 'reader', at: 'now', sha256: '' };
  return { ...value, sha256: lockedHash(value) };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-GREEN-MEASURE', title: 'A captain measures locked promises without their product lines', async run(ctx) {
  try {
    const source = process.cwd(), repo = join(ctx.universeRoot, 'repo');
    execFileSync('git', ['clone', '--shared', '--no-checkout', source, repo], { stdio: 'ignore' });
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    execFileSync('git', ['checkout', '--detach', '-q', commit], { cwd: repo });
    const a = cell('A'), b = cell('B'), bad = { ...cell('bad'), sha256: 'wrong' };
    const pieces = makePieces(['A', 'B', 'bad', 'missing'], [a, b, bad], { A: ['src/kit/grid/evidence.ts'], B: ['src/kit/grid/evidence.ts'] }, 2);
    assert.deepEqual(pieces.pieces.map(p => p.map(c => c.cell)), [['A', 'B']]);
    assert.deepEqual(pieces.omitted.map(x => x.cell), ['bad', 'missing']);
    const harmless = `diff --git a/src/kit/grid/evidence.ts b/src/kit/grid/evidence.ts\n--- a/src/kit/grid/evidence.ts\n+++ b/src/kit/grid/evidence.ts\n@@ -1,4 +1,4 @@\n-// A words piece is checked against the named tree, not the body's working folder.\n+// A fact is checked against the named tree, not the body's working folder.\n import { spawnSync } from 'node:child_process';\n import { readFileSync } from 'node:fs';\n import { join } from 'node:path';\n`;
    execFileSync('git', ['apply', '--check', '-'], { cwd: repo, input: harmless });
    const rows = [a, b].map((c, i) => ({ cell: c.cell, row: 'R', text: c.rows[0]![1], scene: 'fleet/GRID-PIECE-WITHOUT-CODE', parts: [{ text: 'P', patch: i ? harmless : patch }] }));
    assert.deepEqual(checkParts([a, b], rows, []), []);
    assert.match(checkParts([a], [], []).join(' '), /missing part A R P/u);
    assert.match(checkParts([a], [{ ...rows[0]!, parts: [{ text: 'extra', patch }] }], []).join(' '), /extra part A R extra/u);
    const before = readFileSync(join(repo, 'src/kit/grid/evidence.ts'), 'utf8');
    const observations: string[] = [];
    const runner = sceneRunner(join(source, 'node_modules'));
    const measured = measurePiece({ repo, stateRoot: join(ctx.universeRoot, 'state'), commit, locked: [a, b], proposals: rows, missing: [] }, { run: (checkout, scene, seeds) => { observations.push(readFileSync(join(checkout, 'src/kit/grid/evidence.ts'), 'utf8')); return runner(checkout, scene, seeds); } });
    assert.deepEqual(measured.errors, []);
    assert.equal(observations.length, 3, 'baseline followed by the two separate trials');
    assert.equal(observations[0], before, 'baseline starts with original file');
    assert.ok(observations[1]?.includes("return 'no evidence';"), 'first trial removes product line');
    assert.equal(observations[2], before.replace('// A words piece is checked against the named tree, not the body\'s working folder.', '// A fact is checked against the named tree, not the body\'s working folder.'), 'second trial starts after first patch was restored');
    assert.equal(readFileSync(join(repo, 'src/kit/grid/evidence.ts'), 'utf8'), before, 'source file remains unchanged');
    assert.equal(measured.results[0]?.record.without, 'red', measured.results[0]?.reason);
    assert.equal(measured.results[1]?.record.without, 'green', measured.results[1]?.reason);
    assert.deepEqual(measured.whole, ['A']);
    const killed = measurePiece({ repo, stateRoot: join(ctx.universeRoot, 'state'), commit, locked: [a], proposals: rows.slice(0, 1), missing: [] }, { run: sceneRunner(join(source, 'node_modules'), 1) });
    assert.equal(killed.results[0]?.record.without, 'not measured');
    assert.deepEqual(killed.whole, []);
    assert.equal(recheckPiece({ repo, stateRoot: join(ctx.universeRoot, 'state'), commit, captainHost: 'one', checkHost: 'one', proposals: rows, results: measured.results, whole: measured.whole }).ok, false);
    ctx.recorder.event('grid.measure', { cells: 2, red: 1, green: 1, killed: 1 });
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the captain did not measure the locked promise', diff: String(error instanceof Error ? error.stack : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
