// SIMKIT-DESIGN-WORLD-6 — Project styles reverse into Design tokens.
// The project fixture lives only in this run's universe. reverseProjectTokens
// reads that text and returns tokens. The assertion compares those tokens with
// literals written here, never with a second read of the product.
// Offline execution is verified separately with an OS network-deny sandbox.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reverseProjectTokens } from '../../../design/design-tokens.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const PROJECT_STYLE = [
  ':root {',
  '  --accent: #9d783f;',
  '  --ink: #1c1915;',
  '  --ground: #f6f1e7;',
  '}',
  '',
].join('\n');

const EXPECTED = [
  { name: '--accent', value: '#9d783f' },
  { name: '--ink', value: '#1c1915' },
  { name: '--ground', value: '#f6f1e7' },
] as const;

// Read failures are reported as failed recovery and failed token assertion, never
// converted to an empty successful result. The reader seam permits fault injection.
export function recoverProjectTokens(fixture: string, relative: string, read: (path: string) => string) {
  try {
    const tokens = reverseProjectTokens([{ path: relative, text: read(fixture) }]);
    const assertionPassed = tokens.length === EXPECTED.length && EXPECTED.every((want, i) => {
      const got = tokens[i];
      return got?.name === want.name && got.value === want.value && got.file === relative;
    });
    return { ok: true as const, assertionPassed, tokens };
  } catch (error) {
    return { ok: false as const, assertionPassed: false, error: String(error) };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-PROJECT-REVERSE-TOKENS',
    title: 'Project styles reverse into Design tokens',
    async run(ctx) {
      const projectDir = join(ctx.universeRoot, 'project');
      mkdirSync(projectDir, { recursive: true });
      const relative = 'styles/tokens.css';
      mkdirSync(join(projectDir, 'styles'), { recursive: true });
      const fixture = join(projectDir, relative);
      writeFileSync(fixture, PROJECT_STYLE);
      ctx.recorder.step('write-project-style');
      const result = recoverProjectTokens(fixture, relative, path => readFileSync(path, 'utf8'));
      const failure = recoverProjectTokens(fixture, relative, () => { throw new Error('injected read failure'); });
      ctx.recorder.event('design.reverse.read-failure', { ok: failure.ok, assertionPassed: failure.assertionPassed });
      if (failure.ok || failure.assertionPassed || !failure.error.includes('injected read failure')) {
        return { ok: false, diff: 'injected read failure did not fail recovery and assertion', reason: 'read-failure-injection' };
      }
      if (!result.ok) return { ok: false, diff: result.error, reason: 'read-failure' };
      const recovered = result.tokens;
      const empty = reverseProjectTokens([]);
      const emptyFile = reverseProjectTokens([{ path: 'empty.css', text: '' }]);
      ctx.recorder.event('design.reverse.empty', { files: empty.length, emptyFile: emptyFile.length });
      if (empty.length !== 0 || emptyFile.length !== 0) {
        return { ok: false, diff: 'empty input must recover no tokens', reason: 'empty-input' };
      }
      ctx.recorder.event('design.reverse', {
        files: 1,
        tokens: recovered.length,
      });
      ctx.recorder.event(SIMKIT_METRIC_EVENT, { tokens: recovered.length });
      if (recovered.length !== EXPECTED.length) {
        return {
          ok: false,
          diff: `recovered ${recovered.length} tokens, expected ${EXPECTED.length}`,
          reason: 'token-count',
        };
      }
      for (let i = 0; i < EXPECTED.length; i += 1) {
        const got = recovered[i];
        const want = EXPECTED[i];
        if (!got || got.name !== want.name || got.value !== want.value || got.file !== relative) {
          return {
            ok: false,
            diff: `${want.name}: got ${JSON.stringify(got)}`,
            reason: 'token-mismatch',
          };
        }
      }
      return { ok: true };
    },
  },
];
