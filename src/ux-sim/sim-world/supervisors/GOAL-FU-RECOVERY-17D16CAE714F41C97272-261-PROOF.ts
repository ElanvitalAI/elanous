import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exceptionPathsPresentFor, gateDiffBaseFor } from '../../../../scripts/ratchets/numguard-base.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// FU-RECOVERY-17D16CAE714F41C97272-261 proof: NUMGUARD total-death in a remoteless
// isolated checkout — git merge-base HEAD origin/main fails, pre-fix gateDiffBase
// produced base '' and threw, killing the whole rules-contract run (17D16CAE).
// The fix (commit f773ff72a9a58) falls back to local HEAD and skips disk-missing
// tracked paths. A full local clone of this repo is ~617MB and stalled both
// engines past the 180s silence cap, so this scenario builds a tiny git repo
// that reproduces the same two failures and runs the REAL repaired functions
// against it (the source file is imported unchanged).
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-17D16CAE714F41C97272-261-PROOF',
  title: 'NUMGUARD survives a remoteless checkout (merge-base fallback + sparse ENOENT skip)',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'tiny');
    mkdirSync(root, { recursive: true });
    const git = (args: string[]) => Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    for (const args of [
      ['init', '-q'],
      ['config', 'user.email', 'proof@example.invalid'],
      ['config', 'user.name', 'proof'],
    ]) {
      const made = git(args);
      if (made.exitCode !== 0) return simWorldFailure('git setup failed: ' + new TextDecoder().decode(made.stderr), 'infra');
    }
    writeFileSync(join(root, 'tracked.ts'), 'export const n = 1;\n');
    const committed = git(['add', 'tracked.ts']);
    if (committed.exitCode !== 0) return simWorldFailure('git add failed', 'infra');
    const saved = git(['commit', '-q', '-m', 'seed']);
    if (saved.exitCode !== 0) return simWorldFailure('git commit failed: ' + new TextDecoder().decode(saved.stderr), 'infra');
    // Isolate: no origin/main, so merge-base HEAD origin/main must fail.
    const mergeBase = git(['merge-base', 'HEAD', 'origin/main']);
    if (mergeBase.exitCode === 0) return simWorldFailure('precondition failed: origin/main still resolvable', 'precondition');
    // Sparse-path ENOENT half: tracked in git, gone from disk.
    rmSync(join(root, 'tracked.ts'));
    if (existsSync(join(root, 'tracked.ts'))) return simWorldFailure('victim file still present', 'precondition');
    ctx.recorder.event('remoteless-sparse', { root });

    let base = '';
    try { base = gateDiffBaseFor(root); }
    catch (error) { return simWorldFailure('gateDiffBase still throws in a remoteless repo: ' + (error instanceof Error ? error.message : String(error)), 'NUMGUARD total death'); }
    const head = new TextDecoder().decode(git(['rev-parse', 'HEAD']).stdout).trim();
    if (base !== head) return simWorldFailure(`merge-base fallback expected local HEAD ${head}, got ${base}`, 'NUMGUARD total death');
    let present: string[] = [];
    try { present = exceptionPathsPresentFor(root); }
    catch (error) { return simWorldFailure('exception scan still dies on a missing tracked file: ' + (error instanceof Error ? error.message : String(error)), 'NUMGUARD total death'); }
    if (present.includes('tracked.ts')) return simWorldFailure('missing tracked file was not skipped', 'NUMGUARD total death');
    ctx.recorder.event('numguard-run', { base, present: present.length });
    return { ok: true };
  },
}];
