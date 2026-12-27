import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const target = 'src/display/coordinator.ts';
const scenario = 'supervisors/GOAL-MAIN-TYPES-B46B0A591348-PROOF';

function run(command: string, args: string[], cwd: string, timeout = 120_000) { // 출처: #37153 public-export loaded-host bound
  // The outer scene checks the post-merge proof; its nested sim only checks types.
  const result = spawnSync(command, args, {
    cwd, encoding: 'utf8', timeout,
    env: { ...process.env, MAIN_TYPES_B46_POST_MERGE_NESTED: '1' },
  });
  if (result.error || result.signal || result.status === null) {
    throw new Error(`${command} did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`);
  }
  return { status: result.status, output: result.stdout + result.stderr };
}

describe('MAIN-TYPES-B46B0A591348 independent evidence', () => {
  test('the real sim command passes, detects the exact diagnostic without the repair, and passes when restored', () => {
    const temp = mkdtempSync(join(tmpdir(), 'main-types-b46-proof-'));
    try {
      const copy = join(temp, 'checkout');
      const clone = run('git', ['clone', '--quiet', '--shared', '--no-checkout', root, copy], root);
      expect(clone.status).toBe(0);
      const checkout = run('git', ['checkout', '--quiet', '--detach', 'HEAD'], copy);
      expect(checkout.status).toBe(0);
      symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'), 'dir');
      const file = join(copy, target);
      const repaired = readFileSync(file, 'utf8');
      const sim = () => run('bun', ['bin/elanous.mjs', 'sim', 'run', scenario, '--cell', 'MAIN-TYPES-B46B0A591348'], copy, 240_000);
      const green = sim();
      expect(green.status).toBe(0);
      expect(green.output).toContain('pass 5/5');
      writeFileSync(file, `${repaired}\nconst deliberateTypecheckRegression = null ?? null;\n`);
      const red = sim();
      expect(red.status).toBe(1);
      expect(red.output).toContain('error TS2871: This expression is always nullish.');
      writeFileSync(file, repaired);
      const restored = sim();
      expect(restored.status).toBe(0);
      expect(restored.output).toContain('pass 5/5');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }, 600_000);
});
