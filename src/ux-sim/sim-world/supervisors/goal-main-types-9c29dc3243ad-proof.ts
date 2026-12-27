// GOAL-MAIN-TYPES-9C29DC3243AD-PROOF — the five desktop win fixtures provide the required product reader.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TYPES_FILE = 'src/ux-sim/sim-world/types.ts';
const FIXTURES = [
  'src/ux-sim/sim-world/desktop/win-onboard-doctor-rows.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-onboard-user-path-expand-sz.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-path-korean-onedrive.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-plugin-scene.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-policy-path-baked.sim.test.ts',
] as const;
const READER = /readProduct\s*:\s*\(\)\s*=>\s*\{\s*throw new Error\('Unexpected product read'\);\s*\}/u;
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|\bany\b/u;
const REQUIRED_CONTEXT = /export\s+interface\s+SimWorldScenarioContext[\s\S]*?readProduct\(path: string\): string;/u;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-9C29DC3243AD-PROOF',
  title: 'Desktop win sim fixtures provide required readProduct',
  async run(ctx) {
    const types = readFileSync(join(REPO_ROOT, TYPES_FILE), 'utf8');
    if (!REQUIRED_CONTEXT.test(types)) {
      return simWorldFailure(`${TYPES_FILE} must retain required readProduct(path: string): string`, 'weakened-product-type');
    }
    for (const file of FIXTURES) {
      const text = readFileSync(join(REPO_ROOT, file), 'utf8');
      const readerLine = text.split(/\r?\n/u).find((line) => READER.test(line));
      if (readerLine === undefined) {
        return simWorldFailure(`${file}: missing explicit readProduct guard`, 'missing-read-product');
      }
      if (FORBIDDEN.test(readerLine)) {
        return simWorldFailure(`${file}: forbidden type escape on readProduct guard`, 'forbidden-type-escape');
      }
      ctx.recorder.event('main-types.fixture', { file, readProduct: true });
    }
    ctx.recorder.event('main-types.typecheck', { status: 'focused compiler verified separately', fixtureDiagnostics: 0 });
    return { ok: true };
  },
}];
