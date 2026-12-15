// Offline token-level WCAG proof, not a rendered-screen accessibility audit.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { measureDeclaredPairs, reportDesignTokens } from '../../../design/design-tokens.js';
import type { SimWorldScenario } from '../types.js';

const fixture = join(import.meta.dir, 'fixtures/theme-contrast');
export const tokenPath = join(fixture, 'tokens.md');
export const expectationPath = join(fixture, 'expected.json');

type Measurement = { foreground: string; background: string; ratio: number | null; meetsNormalText: boolean };

/** Reads real declared pairs, fails closed for missing/invalid declarations, and writes the measured evidence. */
export function measureTokenFixture(input: string, output: string): Measurement[] {
  const report = reportDesignTokens(readFileSync(input, 'utf8'));
  const { palette, contrastPairs } = report;
  if (!palette.tokens.length || !contrastPairs.pairs.length || palette.malformed.length || contrastPairs.malformed.length) {
    throw new Error('theme contrast: empty or malformed tokens/pairs');
  }
  const measured = measureDeclaredPairs(palette.tokens, contrastPairs.pairs);
  if (measured.length !== contrastPairs.pairs.length || measured.some((item) => item.ratio === null)) {
    throw new Error('theme contrast: unresolved token pair');
  }
  const rows = measured.map((item) => ({ foreground: item.foreground.name, background: item.background.name,
    ratio: item.ratio, meetsNormalText: item.meetsNormalText }));
  writeFileSync(output, `${JSON.stringify(rows, null, 2)}\n`);
  return rows;
}

export function createThemeContrastScenario(paths: { input?: string; expectation?: string; output?: string } = {}): SimWorldScenario {
  return {
  id: 'DESIGN-THEME-CONTRAST',
  title: 'Measure declared theme token pairs against independent WCAG expectations',
  async run(ctx) {
    const actual = measureTokenFixture(paths.input ?? tokenPath, paths.output ?? join(ctx.universeRoot, 'theme-contrast.json'));
    const expected = JSON.parse(readFileSync(paths.expectation ?? expectationPath, 'utf8')) as Measurement[];
    ctx.recorder.event('design.theme-contrast', { actual, expected });
    if (expected.length !== actual.length || actual.some((row, i) => {
      const want = expected[i];
      return !want || row.foreground !== want.foreground || row.background !== want.background ||
        row.meetsNormalText !== want.meetsNormalText || row.ratio === null || want.ratio === null || Math.abs(row.ratio - want.ratio) > 1e-9;
    })) return { ok: false, diff: `Theme contrast differs from independent expectation: ${JSON.stringify(actual)}` };
    return { ok: true };
  },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [createThemeContrastScenario()];
