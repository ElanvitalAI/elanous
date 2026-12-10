// SIMKIT-DESIGN-WORLD-6 — Project styles reverse into Design tokens.
// The project fixture lives only in this run's universe. reverseProjectTokens
// reads that text and returns tokens. The assertion compares those tokens with
// literals written here, never with a second read of the product, and never
// opens the network.
import { mkdirSync, writeFileSync } from 'node:fs';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-PROJECT-REVERSE-TOKENS',
    title: 'Project styles reverse into Design tokens',
    async run(ctx) {
      const projectDir = join(ctx.universeRoot, 'project');
      mkdirSync(projectDir, { recursive: true });
      const relative = 'styles/tokens.css';
      writeFileSync(join(projectDir, 'tokens.css'), PROJECT_STYLE);
      ctx.recorder.step('write-project-style');
      const recovered = reverseProjectTokens([{ path: relative, text: PROJECT_STYLE }]);
      ctx.recorder.event('design.reverse', {
        files: 1,
        tokens: recovered.length,
        network: false,
      });
      ctx.recorder.event(SIMKIT_METRIC_EVENT, { tokens: recovered.length, networkCalls: 0 });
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
