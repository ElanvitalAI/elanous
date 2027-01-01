import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { bundledPwaSrcImports } from '../../../self-implement/pwa-import-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45219-PROOF',
  title: 'PWA bundle guard reports side-effect imports crossing into repository src',
  async run(ctx) {
    const { fixture } = parse(readFileSync(new URL('../../worlds/packs/land/GOAL-POST-LAND-CORE-45219-PROOF.yaml', import.meta.url), 'utf8')) as {
      fixture: Record<string, string>;
    };
    const { offenders: expected } = JSON.parse(readFileSync(new URL('../../worlds/expect/land/GOAL-POST-LAND-CORE-45219-PROOF.json', import.meta.url), 'utf8')) as {
      offenders: string[];
    };
    const root = mkdtempSync(join(ctx.universeRoot, 'pwa-boundary-'));
    try {
      for (const [path, source] of Object.entries(fixture)) {
        const file = join(root, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, source);
      }
      const actual = bundledPwaSrcImports(root)
        .filter(({ specifier }) => specifier.endsWith('.js'))
        .map(({ file, specifier }) => `${file} → ${specifier}`).sort();
      ctx.recorder.event('land.pwa-boundary-offenders', { actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, reason: 'PWA bundle guard reported different offenders', diff: JSON.stringify({ actual, expected }) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
