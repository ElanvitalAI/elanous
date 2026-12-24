import { execFileSync } from 'node:child_process';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const product = 'src/ux-sim/sim-world/ops/fu-main-bd623b398ffec962f4d6.ts';
const target = 'src/els/update-all-origin.integration.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49877',
  title: 'Main evidence runs the pinned main tree even from a PR checkout',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'corefix-49877-'));
    const checkout = join(root, 'checkout');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    try {
      const main = git(repo, 'rev-parse', 'origin/main');
      git(root, 'clone', '--shared', '--no-checkout', repo, checkout);
      git(checkout, 'update-ref', 'refs/remotes/origin/main', main);
      git(checkout, 'checkout', '--detach', main);
      symlinkSync(join(repo, 'node_modules'), join(checkout, 'node_modules'), 'dir');
      const run = (label: string) => {
        const state = join(root, label);
        const child = spawnElanousSync([`--test=${state}`, 'sim', 'run', 'ops/FU-MAIN-BD623B398FFEC962F4D6', '--engine', 'legacy', '--seeds', '1', '--json'], {
          bin: join(checkout, 'bin/elanous.mjs'), stateDir: state, cwd: checkout, encoding: 'utf8', timeout: 120_000,
          env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
        });
        try { return { status: child.status, receipt: JSON.parse(String(child.stdout)) }; }
        catch { return { status: child.status, receipt: null }; }
      };
      copyFileSync(join(repo, product), join(checkout, product));
      const ordinary = run('ordinary');
      writeFileSync(join(checkout, target), readFileSync(join(checkout, target), 'utf8').replace('real origin build reports flow through federation into per-host older-seat counts', 'PR-only identity') + '\nthrow new Error("PR-only failure: must not run as main");\n');
      git(checkout, 'add', target);
      git(checkout, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'PR-only failing test');
      const prHead = git(checkout, 'rev-parse', 'HEAD');
      const pr = run('pr');
      const good = (x: typeof pr) => x.status === 0 && x.receipt?.verdict === 'green';
      const failures: string[] = [];
      if (!good(pr)) failures.push(`C1: expected main test green from PR checkout, observed exit ${pr.status} verdict ${pr.receipt?.verdict ?? 'no receipt'}`);
      if (!good(ordinary) || !good(pr)) failures.push(`E1: expected main and PR checkouts green, observed ${ordinary.receipt?.verdict ?? 'no receipt'} and ${pr.receipt?.verdict ?? 'no receipt'}`);
      if (!good(pr) || pr.receipt?.ref !== 'ops/FU-MAIN-BD623B398FFEC962F4D6' || pr.receipt?.sourceHead !== prHead) failures.push(`U1: expected shipped sim CLI green at PR head ${prHead}, observed ${pr.receipt?.verdict ?? 'no receipt'} at ${pr.receipt?.sourceHead ?? 'unknown'}`);
      ctx.recorder.event('main-and-pr', { main, prHead, ordinary, pr });
      return failures.length ? simWorldFailure(failures.join('\u2028'), 'main tree evidence') : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
