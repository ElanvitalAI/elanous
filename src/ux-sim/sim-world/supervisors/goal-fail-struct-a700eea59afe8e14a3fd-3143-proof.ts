import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const linkTest = '두 thin 후보의 .md 링크 합집합이 진입 파일의 모든 .md 링크 대상을 포함한다';
const budgetTest = '상시 주입 예산을 넘지 않는다';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-A700EEA59AFE8E14A3FD-3143-PROOF',
  title: 'Entry freshness rejects the historical missing link and excess budget',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'entry-freshness-checkout');
    mkdirSync(dir, { recursive: true });
    try {
      const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--no-hardlinks', root, dir], { encoding: 'utf8' });
      if (clone.status !== 0) return { ok: false, diff: `Clone failed: ${clone.stderr || clone.error?.message}` };
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
      const run = (name: string) => spawnSync('bun', ['test', 'test/rules-contract.test.ts', '--test-name-pattern', name], { cwd: dir, encoding: 'utf8', timeout: 60000 });
      const validate = (name: string, status: number, needle?: string): string | undefined => {
        const result = run(name);
        const output = result.stdout + result.stderr;
        if (result.status !== status || !output.includes(name) || !output.includes(status === 0 ? '1 pass' : '1 fail') || (needle && !output.includes(needle))) {
          return `Unexpected ${name} result (${result.status}): ${output} ${result.error?.message || ''}`;
        }
      };
      for (const name of [linkTest, budgetTest]) {
        const error = validate(name, 0);
        if (error) return { ok: false, diff: error };
      }
      const candidate = join(dir, 'docs/manual/ENTRY-thin-candidate-AGENTS.md');
      const text = readFileSync(candidate, 'utf8');
      if (!text.includes('../conductor/OPERATING-NORTH-STAR.md')) return { ok: false, diff: 'Expected north-star candidate link missing' };
      writeFileSync(candidate, text.replaceAll('../conductor/OPERATING-NORTH-STAR.md', '../conductor/CONDUCTOR.md'));
      const missing = validate(linkTest, 1, 'OPERATING-NORTH-STAR.md');
      if (missing) return { ok: false, diff: missing };
      writeFileSync(candidate, text);
      const agents = join(dir, 'AGENTS.md');
      const entry = readFileSync(agents, 'utf8');
      writeFileSync(agents, entry + 'x'.repeat(9001));
      const overBudget = validate(budgetTest, 1, 'AGENTS.md');
      if (overBudget) return { ok: false, diff: overBudget };
      writeFileSync(agents, entry);
      for (const name of [linkTest, budgetTest]) {
        const error = validate(name, 0);
        if (error) return { ok: false, diff: error };
      }
      ctx.recorder.event('entry-freshness.proof', { baseline: 'green', missingLink: 'red', overBudget: 'red', restored: 'green' });
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
