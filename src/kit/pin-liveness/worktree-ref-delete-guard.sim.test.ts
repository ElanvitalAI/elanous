import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { runWorktreeRefDeleteGuard, simWorldScenarios } from '../../ux-sim/sim-world/supervisors/worktree-ref-delete-guard.js';

test('WORKTREE-REF-DELETE-GUARD scene · folded copy of a checked-out branch survives cleanup · ordinary merged branch goes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wt-ref-guard-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the guardian branches step and the pin-liveness port each keep refs/heads/op/topic while OP/topic is checked out', () => {
  const root = mkdtempSync(join(tmpdir(), 'wt-ref-guard-parts-'));
  try {
    const r = runWorktreeRefDeleteGuard(root);
    expect(r.maintRc).toBe(0);
    expect(r.afterMaint).toContain('refs/heads/op/topic');
    expect(r.afterMaint).not.toContain('refs/heads/stale-merged');
    expect(r.headResolves).toBe(true);
    expect(r.plan).toMatchObject({ action: 'keep', why: 'checked out in a worktree' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
