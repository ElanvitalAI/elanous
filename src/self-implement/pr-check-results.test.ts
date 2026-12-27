import { expect, test } from 'bun:test';
import { prBody, runSelfImplement } from './orchestrator.js';
import { defaultSeams } from './seams.js';
import { seams } from './test-seams.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('PR body retains observed checks beyond the log excerpt without inventing results', () => {
  const body = prBody('Issue', 'Change', `${'x'.repeat(4000)}\n[test] PASS bun test a.test.ts — 2 pass | 0 fail\n[test] FAIL bun test b.test.ts — 1 fail`);
  expect(body).toContain('- bun test a.test.ts: test=PASS · 2 pass | 0 fail');
  expect(body).toContain('- bun test b.test.ts: test=FAIL · 1 fail');
  expect(prBody('Issue', 'Change', 'unknown')).not.toContain('## Checks run');
  expect(prBody('Issue', 'Change', '[test] PASS')).not.toContain('## Checks run');
});

test('manifestless external gate continues through the real worktree-only path without reporting a pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'external-path-'));
  try {
    for (const options of [{ repoRoot: root }, { targetKind: 'non-git-dir' as const }]) {
      const gate = defaultSeams(options).gate;
      const result = await runSelfImplement({ feature: 'External change', completion: 'worktree-only', memory: false,
        seams: seams({ createWorktree: async () => ({ path: root, branch: 'external-test' }), gate }) });
      expect(result).toMatchObject({ ok: true, stage: 'worktree-completed', gate: { passed: false, skippedNoTestCommand: true, testStepExecuted: false } });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
