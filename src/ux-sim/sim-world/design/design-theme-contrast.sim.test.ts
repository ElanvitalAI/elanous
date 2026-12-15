import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { createThemeContrastScenario, expectationPath, measureTokenFixture, simWorldScenarios, tokenPath } from './design-theme-contrast.js';
import type { SimWorldScenario } from '../types.js';

const roots: string[] = [];
function temp(): string { const path = mkdtempSync(join(tmpdir(), 'theme-contrast-')); roots.push(path); return path; }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('scene produces a simkit receipt from pass and fail fixture pairs', async () => {
  const parent = temp();
  const result = await runSimKit({ ref: 'design/DESIGN-THEME-CONTRAST', seeds: [1, 2, 3], isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
  expect(result.receipt.schema).toBe('simkit-receipt@1');
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8')).verdict).toBe('green');
});

test('actual scene failures propagate into simkit receipts', async () => {
  const root = temp();
  const empty = join(root, 'empty.md');
  writeFileSync(empty, '');
  const scenarios = simWorldScenarios as SimWorldScenario[];
  const original = scenarios[0]!;
  try {
    for (const paths of [
      { input: join(root, 'missing.md') },
      { input: empty },
      { expectation: join(root, 'missing-expectation.json') },
      { output: root },
    ]) {
      scenarios[0] = createThemeContrastScenario(paths);
      const parent = temp();
      const result = await runSimKit({ ref: 'design/DESIGN-THEME-CONTRAST', seeds: [1], isolate: 'inline',
        isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
      expect(result.receipt.verdict).not.toBe('green');
      expect(result.receipt.totals.failures).toBe(1);
      expect(JSON.parse(readFileSync(result.receiptPath!, 'utf8')).totals.failures).toBe(1);
    }
  } finally { scenarios[0] = original; }
});

test('a tampered independent expectation produces a failing simkit receipt with a diff', async () => {
  const root = temp();
  const expected = JSON.parse(readFileSync(expectationPath, 'utf8'));
  expected[0].meetsNormalText = !expected[0].meetsNormalText;
  const expectation = join(root, 'tampered.json');
  writeFileSync(expectation, JSON.stringify(expected));
  const scenarios = simWorldScenarios as SimWorldScenario[];
  const original = scenarios[0]!;
  try {
    scenarios[0] = createThemeContrastScenario({ expectation });
    const result = await runSimKit({ ref: 'design/DESIGN-THEME-CONTRAST', seeds: [1], isolate: 'inline',
      isolationDeps: { lockParent: root, portFree: async () => true }, parent: root, publish: () => null, sourceHead: null });
    expect(result.receipt.verdict).not.toBe('green');
    expect(result.receipt.totals.failures).toBe(1);
    expect(result.receipt.runs[0]?.firstDiff).toContain('Theme contrast differs from independent expectation');
    const written = JSON.parse(readFileSync(result.receiptPath!, 'utf8'));
    expect(written.totals.failures).toBe(1);
    expect(written.runs[0].firstDiff).toContain('Theme contrast differs from independent expectation');
  } finally { scenarios[0] = original; }
});

test('final simkit receipt write failure rejects the run', async () => {
  const parent = temp();
  await expect(runSimKit({ ref: 'design/DESIGN-THEME-CONTRAST', seeds: [1], isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null,
    onRow: (row) => {
      const root = dirname(dirname(dirname(row.summaryPath)));
      mkdirSync(join(root, 'simkit-receipt.json'));
    },
  })).rejects.toThrow();
});

test('rejects missing, empty and unresolved tokens and propagates measurement write failure', () => {
  const root = temp(); const input = join(root, 'tokens'); const output = join(root, 'receipt.json');
  expect(() => measureTokenFixture(input, output)).toThrow();
  writeFileSync(input, '## Palette\n\n## Contrast pairs\n');
  expect(() => measureTokenFixture(input, output)).toThrow('empty or malformed');
  writeFileSync(input, '## Palette\n- --ink: #000000\n\n## Contrast pairs\n- --ink on --missing\n');
  expect(() => measureTokenFixture(input, output)).toThrow('unresolved');
  expect(() => measureTokenFixture(tokenPath, root)).toThrow();
});
