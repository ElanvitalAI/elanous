import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { judgePregateAuthorTreeDirty, runPregateAuthorTreeDirtyFixtures } from './pregate-author-tree-dirty.js';

const PACK_ROOT = resolve(import.meta.dir, '../../worlds');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/pregate-author-tree-dirty.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('PREGATE-AUTHOR-TREE-DIRTY', () => {
  test('pregate gates the PR head commit even when another worktree is dirty', () => {
    const result = runPregateAuthorTreeDirtyFixtures();
    expect(result.detachedCallerDirtyPrTree).toEqual({
      status: 0, stdout: expect.stringContaining('PREGATE_CALLER_GUARD_PASSED'), stderr: '',
    });
    expect(result.cleanPrCallerDirtySibling).toEqual({
      status: 0, stdout: expect.stringContaining('PREGATE_CALLER_GUARD_PASSED'), stderr: '',
    });
    expect(result.dirtyPrCaller.status).toBe(2);
    expect(judgePregateAuthorTreeDirty(result)).toEqual({ c1: true, e1: true });
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed}: registered scene passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-pregate-author-tree-dirty-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot: PACK_ROOT, only: 'PREGATE-AUTHOR-TREE-DIRTY', seed, engine: 'both',
        expectFile: SHARD_EXPECT, expectBaseFile: null, runDir,
      });
      expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
        ['legacy', 'pass', 'pass', null],
        ['graph', 'pass', 'pass', null],
      ]);
    });
  }
});
