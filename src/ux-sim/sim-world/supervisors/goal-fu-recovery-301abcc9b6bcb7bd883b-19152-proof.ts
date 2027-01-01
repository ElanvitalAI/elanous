// GOAL-FU-RECOVERY-301ABCC9B6BCB7BD883B-19152-PROOF — Repair capsules keep their pinned repair base
// CAUSE: src/worker/fleet-child-harness.ts — the repair worktree used ELANOUS_UNIVERSE_HEAD_SHA before the PR's explicit comparison base, so a newer main commit was written as repair-base and the pre-push ancestry guard rejected the proposed head.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { capsuleRepairComparisonBase } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const run = async (ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> => {
  const root = mkdtempSync(join(ctx.universeRoot, 'repair-pin-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    git('add', '.'); git('commit', '-qm', 'pinned repair base');
    const comparison = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'pr');
    writeFileSync(join(repo, 'repair.txt'), 'repair\n');
    git('add', '.'); git('commit', '-qm', 'PR head');
    const repairHead = git('rev-parse', 'HEAD');
    git('switch', '-q', 'main');
    writeFileSync(join(repo, 'main.txt'), 'new main\n');
    git('add', '.'); git('commit', '-qm', 'main moved');
    const movedMain = git('rev-parse', 'HEAD');
    git('switch', '-q', 'pr');
    writeFileSync(join(repo, 'fix.txt'), 'fixed\n');
    git('add', '.'); git('commit', '-qm', 'repair fix');
    const proposedHead = git('rev-parse', 'HEAD');

    const oldChoice = movedMain;
    // git exits 1 for the old, moved-main choice; spawnSync keeps that refusal observable without throwing.
    const oldProbe = Bun.spawnSync(['git', '-C', repo, 'merge-base', '--is-ancestor', oldChoice, proposedHead]);
    const fixedChoice = capsuleRepairComparisonBase(true, movedMain, comparison);
    if (!fixedChoice) throw new Error('comparison base missing');
    const fixedProbe = Bun.spawnSync(['git', '-C', repo, 'merge-base', '--is-ancestor', fixedChoice, proposedHead]);
    assert.equal(oldProbe.exitCode, 1);
    assert.equal(fixedChoice, comparison);
    assert.equal(fixedProbe.exitCode, 0);
    assert.notEqual(repairHead, proposedHead);
    ctx.recorder.event('repair-base-ancestry', {
      old: { base: oldChoice, proposedHead, status: oldProbe.exitCode, line: 'pinned repair base is not an ancestor of the proposed head' },
      fixed: { base: fixedChoice, proposedHead, status: fixedProbe.exitCode },
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error), diff: String(error) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-301ABCC9B6BCB7BD883B-19152-PROOF',
  title: 'Repair capsules preserve the explicit pinned comparison base',
  run,
}];
