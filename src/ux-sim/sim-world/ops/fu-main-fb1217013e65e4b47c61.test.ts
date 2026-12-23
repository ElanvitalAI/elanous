import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import {
  discoverTestIdentitiesViaRunner,
  listAndReadAtPinnedRevision,
  simWorldScenarios,
  verifyMainCheckout,
} from './fu-main-fb1217013e65e4b47c61.js';

test('runner discovery finds suite with unbalanced paren and parameterized test.each', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb121701-runner-'));
  try {
    const file = join(dir, 'probe.test.ts');
    writeFileSync(
      file,
      [
        "import { describe, expect, test } from 'bun:test';",
        "describe('suite)', () => {",
        "  test.each([['alpha'], ['beta']])('param %s', (v) => expect(v).toBeTruthy());",
        '});',
        '',
      ].join('\n'),
    );
    const ids = discoverTestIdentitiesViaRunner(file);
    expect(ids).toEqual(['suite) > param alpha', 'suite) > param beta']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pinned main revision check rejects PR head checkout and read failures', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb121701-git-'));
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd: dir,
        encoding: 'utf8',
      }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'a.test.ts'), "import { test, expect } from 'bun:test';\ntest('a', () => expect(1).toBe(1));\n");
    git('add', '.');
    git('commit', '-q', '-m', 'main');
    const mainSha = git('rev-parse', 'HEAD');
    verifyMainCheckout(dir, mainSha);

    git('checkout', '-q', '-b', 'pr-head');
    expect(() => verifyMainCheckout(dir, mainSha)).toThrow(/expected main/);

    const files = listAndReadAtPinnedRevision(dir, mainSha);
    expect(files.map((f) => f.file)).toEqual(['a.test.ts']);
    expect(() =>
      listAndReadAtPinnedRevision(dir, mainSha, () => {
        throw new Error('EIO');
      }),
    ).toThrow(/EIO/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scene records runner-discovery and main-revision-check events and stays unresolved red', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fb121701-scene-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const ctx = {
      universeRoot: root,
      seed: 1,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
    } as unknown as SimWorldScenarioContext;
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({
      ok: false,
      diff: 'original failure report needed',
      reason: 'original test identity for failure 92C6BEDAB606CE417CCE-113 cannot be restored; unresolved',
    });
    expect(events.map((e) => e.kind)).toEqual(['fixture-failure', 'runner-discovery', 'main-revision-check']);
    expect(events[1]!.data).toMatchObject({ parenSuiteFound: true, parameterizedFound: true });
    expect(events[2]!.data).toMatchObject({ prHeadRejected: true, readFailureRejected: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
