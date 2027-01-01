import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { growth, scanRepo } from '../../../../scripts/ratchets/llm-catalog-literals.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-60A7BABF5515987D713A4D7F-PROOF',
  title: 'Frozen model catalog ratchet remains green',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const result = spawnSync(process.execPath, ['test', 'scripts/ratchets/llm-catalog-literals.test.ts', '-t', 'no file carries more model-id lines than the frozen baseline'], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) return simWorldFailure(`Named tree check failed: ${result.error?.message ?? output}`);

    // Exercise the actual scanner against an isolated proposed change and a neighboring file.
    const root = join(ctx.universeRoot, 'catalog-proof');
    mkdirSync(join(root, 'src'), { recursive: true });
    const neighbor = join(root, 'src', 'neighbor.ts');
    const source = join(root, 'src', 'change.ts');
    writeFileSync(neighbor, 'export const unrelated = 42;\n');
    writeFileSync(source, 'export const model = "' + 'gpt-' + '5.999-fixture";\n');
    const violations = growth(scanRepo(root), {});
    if (JSON.stringify(violations) !== JSON.stringify(['src/change.ts 1 > 0'])) return simWorldFailure(`Unexpected violations: ${JSON.stringify(violations)}`);
    writeFileSync(source, 'export const model = "catalog-slot";\n');
    if (JSON.stringify(growth(scanRepo(root), {})) !== '[]') return simWorldFailure('Repaired tree must have no growth');
    if (readFileSync(neighbor, 'utf8') !== 'export const unrelated = 42;\n') return simWorldFailure('Unrelated change was altered');
    ctx.recorder.event('catalog-proof', { namedTest: 'passed', violations, neighbor: 'intact' });
    return { ok: true };
  },
}];
