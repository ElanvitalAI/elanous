import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { receiptDelta, planPregateDelta } from './receipt-delta.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

function scene() {
  const repo = mkdtempSync(join(tmpdir(), 'receipt-delta-'));
  roots.push(repo);
  const git = gitAt(repo);
  const g = (...args: string[]) => {
    const out = git(args);
    if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`);
    return out.stdout.trim();
  };
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
    g('add', path);
    g('commit', '-qm', `update ${path}`);
    return g('rev-parse', 'HEAD');
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Receipt Test');
  g('config', 'user.email', 'receipt@example.invalid');
  g('config', 'commit.gpgsign', 'false');
  return { repo, g, put };
}

test('one-line .rules/reviews append preserves the prior receipt, not a replacement', () => {
  const s = scene();
  const old = s.put('.rules/reviews/changes.txt', 'first review\n');
  const next = s.put('.rules/reviews/changes.txt', 'first review\nsecond review\n');
  expect(receiptDelta(s.repo, old, next)).toEqual({ verdict: 'preserve', affectedChecks: [] });
  const replacement = s.put('.rules/reviews/changes.txt', 'different review\n');
  expect(receiptDelta(s.repo, next, replacement).verdict).toBe('full');
});

test('doc-only changes preserve the receipt', () => {
  const s = scene();
  const old = s.put('src/core.ts', 'export const core = 1;\n');
  const next = s.put('docs/core.md', '# Core\n');
  expect(receiptDelta(s.repo, old, next).verdict).toBe('preserve');
});

test('one-file source diff names only its affected checks and chains to the measured head', () => {
  const s = scene();
  s.put('src/other.test.ts', 'test("other", () => {});\n');
  const old = s.put('src/core.test.ts', 'test("core", () => {});\n');
  const next = s.put('src/core.ts', 'export const core = 2;\n');
  expect(receiptDelta(s.repo, old, next)).toEqual({
    verdict: 'delta', parentHead: old, affectedChecks: ['changed-tsc', 'src/core.test.ts'],
  });
  const later = s.put('src/other.ts', 'export const other = 3;\n');
  expect(receiptDelta(s.repo, old, later).verdict).toBe('full');
  expect(receiptDelta(s.repo, 'f'.repeat(40), next).verdict).toBe('full');
});

test('a prior GREEN head can seed a focused delta for a source edit', () => {
  const s = scene();
  s.put('src/core.test.ts', 'import "./core";\n');
  const old = s.put('src/core.ts', 'export const core = 1;\n');
  const next = s.put('src/core.ts', 'export const core = 2;\n');
  expect(planPregateDelta(s.repo, old, next)).toMatchObject({
    parentHead: old, files: ['src/core.ts'], focused: ['src/core.test.ts'],
  });
});

test('a changed policy file requires the ordinary pregate', () => {
  const s = scene();
  const old = s.put('graphs/policies/fixture.yaml', 'schema: 1\n');
  const next = s.put('graphs/policies/fixture.yaml', 'schema: 2\n');
  expect(planPregateDelta(s.repo, old, next)).toBeNull();
});

test('an unchanged head does not issue a child receipt', () => {
  const s = scene();
  const head = s.put('src/core.ts', 'export const core = 1;\n');
  expect(planPregateDelta(s.repo, head, head)).toBeNull();
});
