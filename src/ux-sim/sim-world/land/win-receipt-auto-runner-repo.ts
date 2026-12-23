import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner.js';

/** Seed the fixture Git repository the Windows receipt runner measures. */
export function seedRunnerRepo(root: string) {
  const repo = join(root, 'repository');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  function put(file: string, value: string) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    // ps1-encoding: not-ps1 seed Git repository with source and fixture data
    writeFileSync(join(repo, file), value);
  }
  git('init', '-q');
  put('src/ux-sim/simkit/run.ts', 'export {}');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const file = 'src/platform/win-device.ts';
  put(file, 'export const device = true;');
  put('src/platform/win-device.test.ts', 'test');
  put('src/platform/other.test.ts', 'sibling');
  put('src/platform/win-scene-only.ts', 'export {}');
  put('src/platform/win-unpaired.ts', 'export {}');
  const extra = Array.from({ length: runnerPolicy().tests_per_pr_max }, (_, i) => 'src/platform/win-extra-' + i);
  for (const name of extra) {
    put(name + '.ts', 'export {}');
    put(name + '.test.ts', 'test');
  }
  put('node_modules/ignore', 'excluded');
  put('assets/ignore', 'excluded');
  put('src/ux-sim/sim-world/desktop/device.ts', "import { device } from '../../../platform/win-device.js'; import '../../../platform/win-scene-only.js';");
  put('src/ux-sim/worlds/packs/desktop/device.yaml', 'scenarios: [{id: DEVICE, module: src/ux-sim/sim-world/desktop/device.ts}]');
  git('add', '-f', '.');
  git('commit', '-qm', 'native');
  put(file, 'dirty');
  return { repo, file, extra, head: git('rev-parse', 'HEAD'), mainSha: git('rev-parse', 'origin/main') };
}
