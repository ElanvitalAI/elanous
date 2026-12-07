import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runArrivalElaboration } from './goal-elaborate.js';

test('branch-only file in repair goal', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'elaboration-sim-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  try {
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    writeFileSync(join(cwd, 'existing.ts'), 'existing');
    git('add', '.');
    git('commit', '-m', 'base');
    git('checkout', '-b', 'fleet/repair');
    writeFileSync(join(cwd, 'branch-only.ts'), 'branch');
    git('add', '.');
    git('commit', '-m', 'branch');
    git('update-ref', 'refs/remotes/origin/fleet/repair', 'HEAD');
    git('checkout', 'main');
    git('branch', '-D', 'fleet/repair');
    writeFileSync(join(cwd, 'target-only.ts'), 'target');
    git('add', 'target-only.ts');
    git('commit', '-m', 'target-only');
    unlinkSync(join(cwd, 'target-only.ts'));
    expect(existsSync(join(cwd, 'branch-only.ts'))).toBe(false);
    expect(git('cat-file', '-e', 'refs/remotes/origin/fleet/repair:branch-only.ts').length).toBe(0);
    const goal = 'LAND-REPAIR: target `main`, repair PR #41928 (`fleet/repair`)';
    const run = async (path: string, goalText = goal) => {
      const card = JSON.stringify({ files: [path], newFiles: [], requirements: ['repair'],
        firstTest: { path: 'existing.ts', name: 'repair', redReason: 'missing' }, stage: 'integration', level: 'L2' });
      const events: Array<{ event: string; data: Record<string, unknown> }> = [];
      const result = await runArrivalElaboration({ cwd, goal: goalText, prompt: 'ROUND0',
        callLLM: async ({ systemPrompt }) => systemPrompt?.includes('elaborate') ? card : JSON.stringify({ consistent: true, violations: [] }),
        observe: (event, data) => events.push({ event, data }) });
      return { result, events };
    };
    const present = await run('branch-only.ts');
    expect(present.result.parked).toBe(false);
    expect(present.events.find((event) => event.event === 'goal-elaborated')?.data.outcome).toBe('elaborated');
    const mixed = await run('branch-only.ts', 'LAND-REPAIR: target `main`, repair branch `fleet/repair`');
    expect(mixed.result.parked).toBe(false);
    expect(mixed.events.find((event) => event.event === 'goal-elaborated')?.data.outcome).toBe('elaborated');
    const targetOnly = await run('branch-only.ts', 'LAND-REPAIR: target `fleet/repair`');
    expect(targetOnly.result.parked).toBe(true);
    expect(targetOnly.events.find((event) => event.event === 'goal-elaboration-needs-human')?.data).toMatchObject({
      outcome: 'needs-human', reason: 'goal-elaboration-ungrounded-path',
      violations: ['ungrounded path: branch-only.ts does not exist and is not listed in newFiles'],
    });
    for (const goalText of ['LAND-REPAIR: target `main`, repair branch `fleet/repair`', 'LAND-REPAIR: target `main`']) {
      const targetFile = await run('target-only.ts', goalText);
      expect(targetFile.result.parked).toBe(true);
      expect(targetFile.events.find((event) => event.event === 'goal-elaboration-needs-human')?.data).toMatchObject({
        outcome: 'needs-human', reason: 'goal-elaboration-ungrounded-path',
        violations: ['ungrounded path: target-only.ts does not exist and is not listed in newFiles'],
      });
    }
    const unnamed = await run('branch-only.ts', 'LAND-REPAIR: repair PR #41928');
    expect(unnamed.result.parked).toBe(true);
    expect(unnamed.events.find((event) => event.event === 'goal-elaboration-needs-human')?.data).toMatchObject({
      outcome: 'needs-human', reason: 'goal-elaboration-ungrounded-path',
      violations: ['ungrounded path: branch-only.ts does not exist and is not listed in newFiles'],
    });
    const missing = await run('missing.ts');
    expect(missing.result.parked).toBe(true);
    expect(missing.events.find((event) => event.event === 'goal-elaboration-needs-human')?.data).toMatchObject({
      outcome: 'needs-human', reason: 'goal-elaboration-ungrounded-path',
      violations: ['ungrounded path: missing.ts does not exist and is not listed in newFiles'],
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
