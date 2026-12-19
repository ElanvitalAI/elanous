import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkShipHead, installCapsulePush, pushFeedback } from '../../../worker/capsule-pre-push.js';

test('CEO-MARK-PREPUSH-CHECK: local push and capsule ship refuse the same head across restart', () => {
  const root = mkdtempSync(join(tmpdir(), 'public-push-'));
  const cwd = join(root, 'tree');
  const remote = join(root, 'remote.git');
  const repo = resolve(import.meta.dir, '../../../..');
  const table = join(root, 'redactions.tsv');
  const env = { ...process.env, ELANOUS_EXPORT_REDACTIONS: table, ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_BASE_CACHE_DIR: join(root, 'cache') };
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
    const red = commit('export const value = 1;\n// ' + mark);
    const rejected = push();
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain('src/change.ts:2 ceo-mark');
    expect(git('--git-dir', remote, 'rev-parse', 'topic')).toBe(base);
    expect(installCapsulePush(cwd)).toBe(dir);
    expect(pushFeedback(dir)?.message).toContain('src/change.ts:2');
    expect(() => checkShipHead(cwd, dir, red)).toThrow();
    expect(pushFeedback(dir)?.message).toContain('src/change.ts:2 ceo-mark');

    const key = 'syntheticPrivateKey';
    writeFileSync(table, key + '\tplaceholder\n');
    commit('export const value = {\n  ' + key + ': true,\n};');
    const privatePush = push();
    expect(privatePush.status).not.toBe(0);
    expect(privatePush.stderr).toContain('src/change.ts:2:3');
    expect(privatePush.stderr).not.toContain(key);
    const green = commit('export const value = 2;');
    const accepted = push();
    expect(accepted.status).toBe(0);
    expect(pushFeedback(dir)).toBeNull();
    expect(git('--git-dir', remote, 'rev-parse', 'topic')).toBe(green);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000); // Same loaded-host bound as the PUBLIC-EXPORT pregate.
