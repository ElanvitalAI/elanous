import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { countSource, scanRepo } from '../../../../scripts/ratchets/llm-catalog-literals.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-C9104501C85822DB950028E5-PROOF',
  title: 'Catalog-migrated files remain free of model literals',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const files = ['graphs/policies/llm/hands.yaml', 'src/anthropic/models.ts', 'src/autopilot/mission-engine.ts',
      'src/autopilot/mission-se-bridge.ts', 'src/llm/mission-router.ts', 'src/llm/model-defaults.ts',
      'src/seat/model-by-difficulty.ts', 'src/self-dev/role-provider-chain.ts'];
    for (const file of files) {
      const count = countSource(readFileSync(join(repo, file), 'utf8'));
      if (count !== 0) return { ok: false, diff: `${file}: expected 0 catalog literals, got ${count}` };
    }
    const test = spawnSync(process.execPath, ['test', 'scripts/ratchets/llm-catalog-literals.test.ts', '-t', 'the files this PR moved onto the catalog stay at zero'], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    if (test.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
      return { ok: false, diff: `Named check did not pass: ${test.error?.message ?? output.slice(-2000)}` };
    }
    // Scan a fake unrelated change as well; the scan must report it without changing its bytes.
    const unrelated = join(ctx.universeRoot, 'src/unrelated.ts');
    mkdirSync(dirname(unrelated), { recursive: true });
    const modelId = ['gpt', '-5.6', '-sol'].join('');
    const original = `const example = '${modelId}';\n`;
    writeFileSync(unrelated, original);
    const counts = scanRepo(ctx.universeRoot);
    if (counts['src/unrelated.ts'] !== 1 || readFileSync(unrelated, 'utf8') !== original) {
      return { ok: false, diff: 'Unrelated source was not preserved and independently counted' };
    }
    ctx.recorder.event('catalog.zero', { files: files.length, namedCheckPass: true, unrelatedCount: counts['src/unrelated.ts'] });
    return { ok: true };
  },
}];
