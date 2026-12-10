import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runLivePregateCallerFixtures } from '../ux-sim/sim-world/self-implement/pregate-author-tree-caller-only-live-pregate.js';
import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';

const scene = 'PREGATE-AUTHOR-TREE-CALLER-ONLY-LIVE-PREGATE';
const packRoot = resolve(import.meta.dir, '../ux-sim/worlds');

test('live pregate accepts clean caller with dirty same-PR sibling and refuses dirty caller', () => {
  const { clean, dirty, caller, callerReal } = runLivePregateCallerFixtures();
  expect({ status: clean.status, stdout: clean.stdout, stderr: clean.stderr }).toEqual({
    status: 0, stdout: expect.stringContaining('PREGATE_CALLER_GUARD_PASSED'), stderr: '',
  });
  expect(dirty.status).toBe(2);
  // macOS 러너(RED 44426-4972585f6349-minim5): git --show-toplevel이 /private/var… 실경로를 인용한다 — 두 형태 모두 수용
  expect(
    dirty.stderr.includes(`PREGATE_REFUSED AUTHOR_TREE_DIRTY ${caller}`)
      || dirty.stderr.includes(`PREGATE_REFUSED AUTHOR_TREE_DIRTY ${callerReal}`)
  ).toBe(true);
});

test('registered SimKit acceptance scene reports PASS on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'pregate-caller-sim-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'self-implement', packRoot, only: scene, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/self-implement/pregate-author-tree-caller-only-live-pregate.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
