import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { missionLaunchScript } from '../../../kit/fleet-conductor/graph-nodes.js';
import { pushFeedback } from '../../../worker/capsule-pre-push.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HAND-PR-CHANGED-TSC-RED-PROOF',
  title: 'Capsule changed-tsc rejects broken PR heads and returns diagnostics',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'hand-tsc-'));
    const repo = join(root, 'tree');
    const remote = join(root, 'origin.git');
    const trace = join(root, 'checks.jsonl');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const broken = 'const count: number = "bad";';
    const modules = resolve(import.meta.dir, '../../../../node_modules');
    try {
      mkdirSync(join(repo, 'src'), { recursive: true });
      mkdirSync(join(repo, 'scripts'));
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'Sim');
      git('config', 'user.email', 'sim@example.invalid');
      git('init', '-q', '--bare', remote);
      git('remote', 'add', 'origin', remote);
      writeFileSync(join(repo, '.gitignore'), 'node_modules\n.worktrees\n');
      symlinkSync(modules, join(repo, 'node_modules'));
      for (const name of ['tsconfig', 'tsconfig.gate', 'tsconfig.pwa-env']) {
        writeFileSync(join(repo, name + '.json'), JSON.stringify({
          compilerOptions: { types: [], skipLibCheck: true }, include: ['src/**/*.ts'],
        }));
      }
      // Record the hook's placement and arguments, then forward unchanged to the real one-file gate.
      const checker = resolve(import.meta.dir, '../../../../scripts/ci-typecheck-changed.ts');
      writeFileSync(join(repo, 'scripts/ci-typecheck-changed.ts'), `
        import { appendFileSync } from 'node:fs';
        import { spawnSync } from 'node:child_process';
        const args = process.argv.slice(2);
        appendFileSync(${JSON.stringify(trace)}, JSON.stringify([process.cwd(), args, process.env.TSC_BASE_REF]) + '\\n');
        const run = spawnSync('bun', ['run', ${JSON.stringify(checker)}, ...args], {
          stdio: 'inherit', env: { ...process.env, ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_BASE_CACHE_DIR: ${JSON.stringify(join(root, 'cache'))} },
        });
        process.exit(run.status ?? 1);
      `);
      const change = 'src/change.ts';
      writeFileSync(join(repo, change), 'const count: number = 1;');
      git('add', '.');
      git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD');
      git('commit', '--allow-empty', '-qm', 'advance main');
      const mainTip = git('rev-parse', 'HEAD');
      git('push', '-q', 'origin', 'main', `${base}:refs/heads/repair`);
      git('reset', '--hard', base);
      const refs = () => git('--git-dir', remote, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads');
      const unchanged = 'main ' + mainTip + '\nrepair ' + base;
      const checkedAt = (cwd: string) => {
        const lines = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line) as [string, string[], string]);
        return lines.some(([at, args, ref]) => realpathSync(at) === realpathSync(cwd) && JSON.stringify(args) === JSON.stringify(['--local']) && ref === base)
          && lines.every(([, , ref]) => ref !== mainTip);
      };

      // The agent reports done with broken edits. The parent must return the compiler error before opening a PR.
      const prompts: string[] = [];
      let checkout = '';
      let opened = false;
      const driver = createChildHarnessFleetDriver({
        ...realChildHarnessHost,
        start(argv, cwd, env) {
          if (!prompts.length) {
            checkout = cwd;
            symlinkSync(modules, join(cwd, 'node_modules'));
          }
          prompts.push(argv.join(' '));
          writeFileSync(join(cwd, change), broken);
          // A done line alone never invokes the push hook. Commit and attempt the actual PR update.
          return realChildHarnessHost.start(['sh', '-c', 'git add src/change.ts && (git diff --cached --quiet || git commit -qm broken) && git push origin HEAD:refs/heads/repair; echo "CHILD_HARNESS_END done staged"'], cwd, env);
        },
        openDraftPr() { opened = true; return 'https://example.invalid/pull/1'; },
      }, { afterDone: null, rulesGatePolicy: null, salvagePushPolicy: null });
      const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
      const input = {
        goal: 'repair', owner: 'sim', budget: JSON.stringify({ turns: 2 }),
        params: { repo, runtime: 'eln' },
      };
      const child = await driver.spawn(input, policy, () => {});
      await driver.cleanup!(child.ref, policy);
      const end = driver.end(child.ref);
      const state = end?.state;
      const returned = end?.reason.includes('TS2322') === true || prompts[1]?.includes('TS2322') === true;
      ctx.recorder.event('child.push', { state, reason: end?.reason, opened, returned, refs: refs() });
      if (opened || refs() !== unchanged || state !== 'blocked' || !returned || !checkedAt(checkout)) {
        return simWorldFailure('Child RED must return TS2322 from its worktree and leave all PR heads untouched.');
      }

      const launch = missionLaunchScript({ pathEnv: 'true', work: JSON.stringify(root),
        checkout: 'cd "$w/tree" || exit 1', command: 'echo {} > "$w/receipt.tmp"' });
      execFileSync('sh', ['-c', launch], { cwd: repo });
      const push = (source: string) => {
        writeFileSync(join(repo, change), source);
        git('commit', '-qm', 'change', '--', change);
        return spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/repair'], { cwd: repo, encoding: 'utf8' });
      };
      const red = push(broken);
      const hooks = git('config', 'core.hooksPath');
      const feedback = pushFeedback(hooks);
      ctx.recorder.event('hand.push', { status: red.status, feedback: feedback?.message, refs: refs() });
      if (red.status === 0 || !red.stderr.includes('TS2322') || refs() !== unchanged || !checkedAt(repo)
        || (!feedback || realpathSync(feedback.checkout) !== realpathSync(repo)) || !feedback.retry || !feedback.message.includes('TS2322')) {
        return simWorldFailure('Hand RED must refuse the update and return TS2322 to the pushing checkout.');
      }
      const fixed = push('const count: number = 2;');
      if (fixed.status !== 0 || pushFeedback(hooks) || git('--git-dir', remote, 'rev-parse', 'repair') !== git('rev-parse', 'HEAD')) {
        return simWorldFailure('A repaired push must advance the PR head and clear feedback.');
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
