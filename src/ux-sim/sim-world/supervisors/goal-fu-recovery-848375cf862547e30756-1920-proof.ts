// GOAL-FU-RECOVERY-848375CF862547E30756-1920-PROOF: the repair-diff refusal must name the outside files.
// A count-only refusal (`outside target 2/1`) made the repair body guess which files were out of scope and
// burn its attempt budget. Drives the real standalone pre-push hook in an isolated git fixture, exactly as
// a capsule push reaches it.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HOOK = join(import.meta.dir, '..', '..', '..', 'worker', 'pre-push-hook.ts');

export async function runRepairDiffNamingRegression(_ctx: SimWorldScenarioContext, hookPath: string = HOOK): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'fu-recovery-1920-repo-'));
  const bare = mkdtempSync(join(tmpdir(), 'fu-recovery-1920-origin-'));
  const hookDir = mkdtempSync(join(tmpdir(), 'fu-recovery-1920-hook-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    git('init', '-b', 'main', '.');
    git('config', 'user.email', 'sim@example.test');
    git('config', 'user.name', 'sim');
    writeFileSync(join(root, 'README.md'), 'base\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'base');
    const main = git('rev-parse', 'HEAD');
    execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
    git('remote', 'add', 'origin', bare);
    git('push', '--quiet', 'origin', 'main');

    // The legit repair touches only its target file; the retry under test sneaks in two outside files.
    git('checkout', '--quiet', '-b', 'repair');
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'repair body');
    const target = git('rev-parse', 'HEAD');
    git('checkout', '--quiet', '-b', 'rogue');
    writeFileSync(join(root, 'src', 'rogue.ts'), 'export const rogue = 1;\n');
    mkdirSync(join(root, 'scenes'), { recursive: true });
    writeFileSync(join(root, 'scenes', 'diff-refused'), 'stray note\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'repair body with outside files');
    const head = git('rev-parse', 'HEAD');

    // Hook state: pinned ends and a small budget so the refusal fires on the outside clause alone
    // (changed 3/4 is inside the cap, outside 2/1 is over it).
    writeFileSync(join(hookDir, 'settings.json'), JSON.stringify({
      fileCap: 4, extraFiles: 1, errors: 5, repairs: 2, ratchetGuides: {},
      repairRemote: 'origin', repoUrl: bare, fetchTimeoutS: 10, installTimeoutS: 10,
    }));
    writeFileSync(join(hookDir, 'repair-head'), target);
    writeFileSync(join(hookDir, 'repair-base'), main);

    // The hook reads its state from its own directory (it is copied to the capsule host), so stage a copy
    // beside the settings instead of running the checkout original, which would look for state in src/worker.
    const localHook = join(hookDir, 'pre-push-hook.ts');
    copyFileSync(hookPath, localHook);
    const run = spawnSync(process.execPath, [localHook], {
      cwd: root,
      input: `${'0'.repeat(40)} ${head} refs/heads/rogue\n`,
      encoding: 'utf8',
    });

    const problems: string[] = [];
    if (run.error) problems.push('hook did not run: ' + String(run.error));
    else if (run.status === 0) problems.push('hook accepted a push carrying outside files');
    const message = existsSync(join(hookDir, 'diff-refused')) ? readFileSync(join(hookDir, 'diff-refused'), 'utf8') : '';
    if (!message.startsWith(`Repair diff refused for ${target} at ${head}`)) problems.push('refusal header missing: ' + message.slice(0, 120));
    // The repair (merged as #51147) names the outside files after the counts; the old body stopped at the count.
    const counts = 'outside target 2/1';
    const names = ['scenes/diff-refused', 'src/rogue.ts'];
    if (!message.includes(counts)) problems.push('refusal lacks the outside counts: ' + message.slice(0, 200));
    for (const name of names) {
      if (!message.includes(name)) problems.push('refusal does not name outside file ' + name + ': ' + message.slice(0, 200));
      if (!run.stderr.includes(name)) problems.push('stderr does not name outside file ' + name);
    }
    if (!existsSync(join(hookDir, 'feedback'))) problems.push('no feedback file written');
    else if (!readFileSync(join(hookDir, 'feedback'), 'utf8').includes('src/rogue.ts')) problems.push('feedback does not carry the outside names');

    // Reproduce the recorded 7/60, outside 5/3 case independently of the naming case.
    git('checkout', '--quiet', '-b', 'evidence-repair', main);
    writeFileSync(join(root, 'target-one.txt'), 'target one\n');
    writeFileSync(join(root, 'target-two.txt'), 'target two\n');
    git('add', '-A');
    git('commit', '--quiet', '-m', 'two target files');
    const evidenceTarget = git('rev-parse', 'HEAD');
    for (const path of [
      'src/ux-sim/worlds/packs/supervisors/proof.yaml',
      'src/ux-sim/worlds/expect/supervisors/proof.json',
      'src/ux-sim/sim-world/supervisors/proof.ts',
      'src/ux-sim/sim-world/supervisors/proof.sim.test.ts',
      'extra.txt',
    ]) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), 'evidence\n');
    }
    git('add', '-A');
    git('commit', '--quiet', '-m', 'proof scene and extra file');
    const evidenceHead = git('rev-parse', 'HEAD');
    writeFileSync(join(hookDir, 'settings.json'), JSON.stringify({
      fileCap: 60, extraFiles: 3, errors: 5, repairs: 2, ratchetGuides: {},
      repairRemote: 'origin', repoUrl: bare, fetchTimeoutS: 10, installTimeoutS: 10,
    }));
    writeFileSync(join(hookDir, 'repair-head'), evidenceTarget);
    rmSync(join(hookDir, 'diff-refused'), { force: true });
    writeFileSync(join(hookDir, 'types-elsewhere'), '');
    const evidenceRun = spawnSync(process.execPath, [localHook], {
      cwd: root,
      input: `${'0'.repeat(40)} ${evidenceHead} refs/heads/evidence-repair\n`,
      encoding: 'utf8',
    });
    const evidenceRefusal = existsSync(join(hookDir, 'diff-refused'))
      ? readFileSync(join(hookDir, 'diff-refused'), 'utf8') : '';
    if (evidenceRun.status !== 0 || evidenceRun.error)
      problems.push(`7/60 evidence repair: expected hook exit 0, observed ${evidenceRun.status} ${String(evidenceRun.error ?? '')}: ${evidenceRefusal || evidenceRun.stderr}`);
    if (evidenceRefusal) problems.push(`7/60 evidence repair: expected no diff-refused, observed ${evidenceRefusal}`);

    if (problems.length) return { ok: false, diff: problems.join('\n'), reason: 'repair-diff-refused must name the outside files' };
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
    rmSync(hookDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-848375CF862547E30756-1920-PROOF',
    title: 'Prove the repair-diff refusal names the outside files so repairs stop guessing',
    run: runRepairDiffNamingRegression,
  },
];
