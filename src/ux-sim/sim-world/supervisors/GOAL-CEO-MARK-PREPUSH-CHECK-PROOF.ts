import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkShipHead, installCapsulePush, pushFeedback } from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario } from '../types.js';

export function exercisePush(parent: string, afterInstall?: (dir: string) => void) {
  const root = mkdtempSync(join(parent, 'public-push-'));
  const cwd = join(root, 'tree');
  const remote = join(root, 'remote.git');
  const repo = resolve(import.meta.dir, '../../../..');
  const table = join(root, 'redactions.tsv');
  const env = { ...process.env, GIT_ALLOW_PROTOCOL: 'file', ELANOUS_EXPORT_REDACTIONS: table, ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_BASE_CACHE_DIR: join(root, 'cache') };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const write = (path: string, text: string) => writeFileSync(join(cwd, path), text);
  const commit = (text: string) => {
    write('src/change.ts', text);
    git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const push = () => spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/topic'], { cwd, env, encoding: 'utf8' });
  try {
    for (const dir of ['src', 'scripts', 'release']) mkdirSync(join(cwd, dir), { recursive: true });
    git('init', '-q', '-b', 'main');
    git('init', '--bare', '-q', remote);
    git('remote', 'add', 'origin', remote);
    write('.gitignore', 'node_modules\n');
    symlinkSync(join(repo, 'node_modules'), join(cwd, 'node_modules'));
    for (const name of ['src/ux-sim', 'src/util', 'scripts/skill-boundary.ts', 'scripts/ci-typecheck-changed.ts']) {
      symlinkSync(join(repo, name), join(cwd, name));
    }
    for (const name of ['public-export', 'public-export-identifier-gate', 'ci-public-export-leak-gate']) {
      const path = 'scripts/' + name + '.ts';
      copyFileSync(join(repo, path), join(cwd, path));
    }
    for (const name of ['tsconfig', 'tsconfig.gate', 'tsconfig.pwa-env']) {
      write(name + '.json', JSON.stringify({ compilerOptions: { types: [], skipLibCheck: true }, include: ['src/change.ts'] }));
    }
    write('release/public-export.yaml', 'include: ["src/**"]\nexclude: []\nreplace: {}\n');
    const mark = '\u{1F451}';
    write('src/untouched.ts', '// ' + mark);
    const base = commit('export const value = 0;');
    git('push', '-q', 'origin', 'main', 'HEAD:refs/heads/topic');
    const dir = installCapsulePush(cwd)!;
    afterInstall?.(dir);
    const red = commit('export const value = 1;\n// ' + mark);
    const rejected = push();
    const tip = () => git('--git-dir', remote, 'rev-parse', 'topic');
    const marker = 'src/change.ts:2 ceo-mark';
    const local = rejected.status === 1 && rejected.stderr.includes(marker) && tip() === base;
    const restarted = installCapsulePush(cwd) === dir && !!pushFeedback(dir)?.message.includes(marker);
    afterInstall?.(dir);
    // Require fresh evidence from ship, even if the preceding push failed for the same reason.
    rmSync(join(dir, 'feedback'), { force: true });
    let ship = false;
    try { checkShipHead(cwd, dir, red); }
    catch { ship = !!pushFeedback(dir)?.message.includes(marker); }

    const key = 'syntheticPrivateKey';
    writeFileSync(table, key + '\tplaceholder\n');
    const privateSource = 'export const value = {\n  ' + key + ': true,\n};';
    const refusesIdentifier = (source: string) => {
      commit(source);
      const result = push();
      return result.status === 1 && result.stderr.includes('src/change.ts:2:3')
        && !result.stderr.includes(key) && tip() === base ? result.stderr : '';
    };
    const identifier = !!refusesIdentifier(privateSource);
    const mixedMarker = refusesIdentifier(privateSource + '\n// ' + mark).includes('src/change.ts:4 ceo-mark');
    const green = commit('export const value = 2;');
    const repaired = push().status === 0 && pushFeedback(dir) === null && tip() === green;
    return { local, restarted, ship, identifier, mixedMarker, repaired };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CEO-MARK-PREPUSH-CHECK-PROOF',
  title: 'Refuse PUBLIC-EXPORT violations before push and capsule ship, then accept the repair',
  async run(ctx) {
    const observed = exercisePush(ctx.universeRoot);
    ctx.recorder.event('pre-push.public-export', observed);
    return Object.values(observed).every(Boolean) ? { ok: true }
      : { ok: false, reason: 'PUBLIC-EXPORT push contract', diff: JSON.stringify(observed) };
  },
}];
