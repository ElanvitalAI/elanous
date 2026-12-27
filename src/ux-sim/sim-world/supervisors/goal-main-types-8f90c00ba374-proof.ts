// GOAL-MAIN-TYPES-8F90C00BA374-PROOF — Goal-post test bundles with supported Bun output configuration
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TEST_FILE = join(REPO_ROOT, 'src/kit/actor-resolve/goal-post.test.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-8F90C00BA374-PROOF',
  title: 'Goal-post test bundles with supported Bun output configuration',
  async run(ctx) {
    const testSource = readFileSync(TEST_FILE, 'utf8');
    const buildCall = testSource.split(/\r?\n/u).find((line) => line.includes('Bun.build('));
    if (buildCall === undefined || /\bwrite\s*:/u.test(buildCall) || !buildCall.includes("outdir: join(root, 'out')")) {
      return simWorldFailure('goal-post test must use a typed, temporary Bun output directory', 'unsupported-BuildConfig-option');
    }
    ctx.recorder.event('main-types.goal-post-build-config', { supportedOutdir: true, writeOption: false });

    const entry = join(ctx.universeRoot, 'entry.ts');
    writeFileSync(entry, `require(${JSON.stringify(join(REPO_ROOT, 'src/loop-agent/v3/agent-yaml.ts'))});\n`);
    const result = await Bun.build({ entrypoints: [entry], target: 'bun', outdir: join(ctx.universeRoot, 'out') });
    if (!result.success) return simWorldFailure('goal-post agent YAML bundle failed', 'bun-build-failed');
    if (result.outputs.length === 0) return simWorldFailure('goal-post bundle emitted no output', 'bun-build-empty');

    ctx.recorder.event('main-types.goal-post-bundle', { success: true, outputCount: result.outputs.length });
    return { ok: true };
  },
}];
