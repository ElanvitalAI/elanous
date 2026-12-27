import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GENERATED_FILE_EXCLUSIONS,
  compareCopiesAndDeadCode,
  scanCopiesAndDeadCode,
} from './copies-and-dead-code.js';

function makeBlock(fnName: string, lines: number): string {
  const body = Array.from({ length: lines - 2 }, (_, i) => `  const step_${i} = ${i + 1};`).join('\n');
  return `export function ${fnName}() {\n${body}\n  return step_0;\n}\n`;
}

function initRepo(root: string) {
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  return git;
}

test('identifies new >=30-line duplicate blocks and new unused exports with names and locations', () => {
  expect(GENERATED_FILE_EXCLUSIONS).toContain('**/generated/**');
  const root = mkdtempSync(join(tmpdir(), 'quality-copies-'));
  try {
    const git = initRepo(root);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/base.ts'), makeBlock('sharedWork', 32));
    writeFileSync(join(root, 'src/index.ts'), "import { sharedWork } from './base.js';\nconsole.log(sharedWork());\n");
    git('add', '.');
    git('commit', '-qm', 'main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');

    // 29-line block should not trigger duplicate check when used; 30-line duplicate + unused export should.
    const twentyNine = Array.from({ length: 27 }, (_, i) => `  const x_${i} = ${i};`).join('\n');
    writeFileSync(join(root, 'src/short.ts'), `export function shortFn() {\n${twentyNine}\n  return x_0;\n}\n`);
    writeFileSync(join(root, 'src/copy.ts'), makeBlock('sharedWork', 32) + '\nexport function deadHelper() { return 42; }\n');
    writeFileSync(join(root, 'src/index.ts'), "import { sharedWork } from './base.js';\nimport { shortFn } from './short.js';\nconsole.log(sharedWork(), shortFn());\n");

    const res = compareCopiesAndDeadCode(root);
    expect(res.kind).toBe('measured');
    if (res.kind !== 'measured') throw new Error(res.reason);
    expect(res.ok).toBe(false);
    expect(res.totalIncreased).toBe(true);
    expect(res.main).toEqual({ duplicates: 0, unusedExports: 0, total: 0 });
    expect(res.head).toEqual({ duplicates: 1, unusedExports: 2, total: 3 });
    expect(res.addedDuplicates).toHaveLength(1);
    expect(res.addedDuplicates[0]).toMatchObject({
      name: 'sharedWork',
      file: 'src/copy.ts',
      startLine: 1,
      endLine: 34,
      lines: 34,
      otherFile: 'src/base.ts',
      otherStartLine: 1,
      otherEndLine: 34,
    });
    expect(res.addedUnusedExports).toEqual([
      { name: 'sharedWork', file: 'src/copy.ts', line: 1 },
      { name: 'deadHelper', file: 'src/copy.ts', line: 35 },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('total on main only goes down and generated files are excluded by the explicit list', () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-ratchet-'));
  try {
    const git = initRepo(root);
    mkdirSync(join(root, 'src/generated'), { recursive: true });
    writeFileSync(join(root, 'src/a.ts'), makeBlock('dupBlock', 30) + '\nexport function oldDead() { return 1; }\n');
    writeFileSync(join(root, 'src/b.ts'), makeBlock('dupBlock', 30));
    writeFileSync(join(root, 'src/index.ts'), "import { dupBlock as a } from './a.js';\nimport { dupBlock as b } from './b.js';\nconsole.log(a(), b());\n");
    git('add', '.');
    git('commit', '-qm', 'main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');

    // Add a generated file with a 32-line copy and an unused export — must be excluded by the list.
    writeFileSync(join(root, 'src/generated/client.ts'), makeBlock('dupBlock', 30) + '\nexport function genUnused() { return 9; }\n');
    writeFileSync(join(root, 'src/custom.gen.ts'), makeBlock('dupBlock', 30) + '\nexport function genUnused2() { return 8; }\n');
    // Remove oldDead from src/a.ts so main total goes down (duplicates 1->1, unusedExports 1->0, total 2->1).
    writeFileSync(join(root, 'src/a.ts'), makeBlock('dupBlock', 30));

    const res = compareCopiesAndDeadCode(root);
    expect(res.kind).toBe('measured');
    if (res.kind !== 'measured') throw new Error(res.reason);
    expect(res.ok).toBe(true);
    expect(res.totalIncreased).toBe(false);
    expect(res.main).toEqual({ duplicates: 1, unusedExports: 1, total: 2 });
    expect(res.head).toEqual({ duplicates: 1, unusedExports: 0, total: 1 });
    expect(res.addedDuplicates).toEqual([]);
    expect(res.addedUnusedExports).toEqual([]);

    // Explicit custom exclusion list leaves out a named file, while non-listed files are still checked.
    writeFileSync(join(root, 'src/custom-ignored.ts'), makeBlock('dupBlock', 30) + '\nexport function ignoredUnused() { return 7; }\n');
    const customExcluded = compareCopiesAndDeadCode(root, { exclude: [...GENERATED_FILE_EXCLUSIONS, 'src/custom-ignored.ts'] });
    expect(customExcluded.kind).toBe('measured');
    if (customExcluded.kind === 'measured') expect(customExcluded.ok).toBe(true);

    const notExcluded = compareCopiesAndDeadCode(root);
    expect(notExcluded.kind).toBe('measured');
    if (notExcluded.kind === 'measured') {
      expect(notExcluded.ok).toBe(false);
      expect(notExcluded.addedUnusedExports.some((e) => e.name === 'ignoredUnused' && e.file === 'src/custom-ignored.ts')).toBe(true);
    }

    // Missing origin/main returns unavailable, never clean.
    git('update-ref', '-d', 'refs/remotes/origin/main');
    expect(compareCopiesAndDeadCode(root).kind).toBe('unavailable');
    expect(compareCopiesAndDeadCode(root, { minLines: 0 }).kind).toBe('unavailable');
    expect(scanCopiesAndDeadCode(new Map([['a.ts', 'export function x() { return 1; }']])).unusedExports).toEqual([
      { name: 'x', file: 'a.ts', line: 1 },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('handles empty repos, within-file duplicates, and fails closed on syntax errors', () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-edges-'));
  try {
    const git = initRepo(root);
    writeFileSync(join(root, 'README.md'), 'empty\n');
    git('add', '.');
    git('commit', '-qm', 'empty');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');

    const emptyRes = compareCopiesAndDeadCode(root);
    expect(emptyRes.kind).toBe('measured');
    if (emptyRes.kind === 'measured') {
      expect(emptyRes.ok).toBe(true);
      expect(emptyRes.head).toEqual({ duplicates: 0, unusedExports: 0, total: 0 });
    }

    mkdirSync(join(root, 'src'), { recursive: true });
    const body30 = Array.from({ length: 30 }, (_, i) => `  const line_${i} = ${i};`).join('\n');
    writeFileSync(join(root, 'src/same.ts'), `function f1() {\n${body30}\n  return line_0;\n}\nfunction f2() {\n${body30}\n  return line_0;\n}\nvoid f1; void f2;\n`);
    const sameFile = compareCopiesAndDeadCode(root);
    expect(sameFile.kind).toBe('measured');
    if (sameFile.kind === 'measured') {
      expect(sameFile.ok).toBe(false);
      expect(sameFile.addedDuplicates).toHaveLength(1);
      expect(sameFile.addedDuplicates[0]!.file).toBe('src/same.ts');
      expect(sameFile.addedDuplicates[0]!.otherFile).toBe('src/same.ts');
    }

    // Broken syntax must fail closed as unavailable, never clean.
    writeFileSync(join(root, 'src/same.ts'), 'export function broken( { {\n');
    const broken = compareCopiesAndDeadCode(root);
    expect(broken.kind).toBe('unavailable');
    expect(broken.kind === 'unavailable' && broken.reason).toContain('src/same.ts does not parse');

    // A file that main cannot parse either is not this change's fault: the rest is measured, and what this change adds is still named.
    writeFileSync(join(root, 'src/helper.ts'), 'export const usedByBroken = 1;\n');
    writeFileSync(join(root, 'src/same.ts'), "import { usedByBroken } from './helper.js';\nconst x = usedByBroken; const x = 2;\n");
    git('add', '.');
    git('commit', '-qm', 'main with a broken file');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    expect(compareCopiesAndDeadCode(root)).toMatchObject({ kind: 'measured', ok: true, unparsedOnMain: [{ file: 'src/same.ts', why: expect.stringContaining('"x"') }] });
    writeFileSync(join(root, 'src/mine.ts'), 'export const nobodyUsesIt = 1;\n');
    expect(compareCopiesAndDeadCode(root)).toMatchObject({ kind: 'measured', ok: false, addedUnusedExports: [{ name: 'nobodyUsesIt', file: 'src/mine.ts' }] });
    writeFileSync(join(root, 'src/mine.ts'), 'const y = 1; const y = 2;\n');
    expect(compareCopiesAndDeadCode(root)).toMatchObject({ kind: 'unavailable', reason: expect.stringContaining('src/mine.ts does not parse') });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
