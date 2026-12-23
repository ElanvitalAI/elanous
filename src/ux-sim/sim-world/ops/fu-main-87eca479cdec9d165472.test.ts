import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identities, makeScenario, scanRepoTests } from './fu-main-87eca479cdec9d165472.js';
import type { SimWorldScenarioContext } from '../types.js';

test('nested static names survive parentheses in strings and comments', () => {
  const names = identities('sample.test.ts', "describe('a )', () => { /* ) */ test('b', () => {}); });");
  expect(names).toContain('sample.test.ts > a ) > b');
});

test('a read failure is reported even in a large scan', () => {
  const files = Array.from({ length: 1001 }, (_, i) => `test-${i}.test.ts`);
  const result = scanRepoTests('/repo', files, 'no-match', path => {
    if (path.endsWith('test-1000.test.ts')) throw new Error('EACCES');
    return "test('ordinary', () => {});";
  });
  expect(result.hits).toEqual([]);
  expect(result.unreadable).toEqual([{ file: 'test-1000.test.ts', error: 'EACCES' }]);
});

async function runScene(mainSource: string, checkoutSource: string) {
  const root = mkdtempSync(join(tmpdir(), 'main-scan-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
    git('init', '-q');
    writeFileSync(join(repo, 'sample.test.ts'), mainSource);
    git('add', '.');
    git('commit', '-qm', 'main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const main = git('rev-parse', 'HEAD').trim();
    writeFileSync(join(repo, 'sample.test.ts'), checkoutSource);
    const events: Array<{ name: string; data: unknown }> = [];
    const ctx = { universeRoot: join(root, 'state'), recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
    const result = await makeScenario(repo, 1).run(ctx);
    return { result, events, main };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test.each([
  ['dynamic title', "const title = 'x'; test(title, () => {});"],
  ['parameterized', "test.each([[1]])('case %i', () => {});"],
  ['broken syntax', "test('broken', () => {"],
])('%s cannot prove absence', async (_label, source) => {
    const { result } = await runScene(source, source);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('unmeasured');
});

test('main evidence reads the pinned main tree, not the checkout', async () => {
  const { result, events, main } = await runScene("test.each([[1]])('case %i', () => {});", "test('ordinary', () => {});");
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.reason).toContain('unmeasured');
  const scan = events.find(e => e.name === 'main-scan');
  expect(scan).toBeDefined();
  expect(scan?.data).toHaveProperty('commit', main);
  const inverse = await runScene("test('ordinary', () => {});", "test.each([[1]])('case %i', () => {});");
  expect(inverse.result.ok).toBe(true);
});
