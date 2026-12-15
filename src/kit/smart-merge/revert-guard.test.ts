import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { loadRevertGuardPolicy } from '../../self-implement/revert-guard.js';
import { withOwnDiffFixture } from '../../ux-sim/sim-world/supervisors/own-diff-carry-and-hunk-guard.js';
import { guard } from './api.js';

test('preserves the shipped history depth and rejects a malformed pack', () => {
  expect(loadRevertGuardPolicy()).toEqual({ depth: 50 });
  const dir = mkdtempSync(join(tmpdir(), 'revert-guard-policy-'));
  try {
    const path = join(dir, 'revert-guard.yaml');
    writeFileSync(path, 'version: 1\nrevert_guard:\n  depth: 7\n');
    expect(loadRevertGuardPolicy(path)).toEqual({ depth: 7 });
    writeFileSync(path, 'version: 1\nrevert_guard:\n  depth: 0\n');
    expect(() => loadRevertGuardPolicy(path)).toThrow('revert_guard.depth');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses a merge that drops the PR condition but accepts an already absorbed change', () => {
  withOwnDiffFixture(tmpdir(), ({ repo, base, old, main, merged, lost, absorbed, conflictingMain }) => {
    const git = gitAt(repo);
    const paths = (from: string, to: string) => git(['diff', '--name-only', '-z', from, to]).stdout.split('\0').filter(Boolean);
    const oldPaths = paths(base, old);
    const resultPaths = paths(conflictingMain, lost);
    expect(oldPaths).toHaveLength(9);
    expect(resultPaths).toHaveLength(8);
    expect(oldPaths.filter(path => !resultPaths.includes(path))).toEqual(['hot.ts']);
    const own = { ownBase: base, ownHead: old };
    expect(guard(repo, { ...own, mainRef: conflictingMain, result: lost })).toMatchObject({
      ok: false, card: 'REFUSE own-hunk-lost: hot.ts:1 — nothing pushed',
    });
    expect(guard(repo, { ...own, mainRef: main, result: merged }).ok).toBe(true);
    expect(guard(repo, { ...own, mainRef: absorbed, result: absorbed }).ok).toBe(true);
  });
});

test('allows a combined condition and catches a dropped hunk in a file that still differs from main', () => {
  withOwnDiffFixture(tmpdir(), ({ repo, base, old, conflictingMain, combined, partialLoss }) => {
    const options = { ownBase: base, ownHead: old, mainRef: conflictingMain };
    expect(guard(repo, { ...options, result: combined }).ok).toBe(true);
    expect(guard(repo, { ...options, result: partialLoss })).toMatchObject({
      ok: false, card: 'REFUSE own-hunk-lost: hot.ts:1 — nothing pushed',
    });
  });
});
