// Real distributed entry in an isolated installed tree. All other modules are linked read-only to this checkout.
import { copyFileSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';

// The PTY process runs only the launcher; that launcher stamps and starts the CLI via spawnElanousSync.
function runPty(launcher: string, root: string, env: NodeJS.ProcessEnv) {
  if (process.platform === 'darwin') {
    return spawnSync('script', ['-q', '/dev/null', process.execPath, launcher], { cwd: root, env, encoding: 'utf8', timeout: 50000 });
  }
  const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  return spawnSync('script', ['-q', '-e', '-c', [process.execPath, launcher].map(quote).join(' '), '/dev/null'], { cwd: root, env, encoding: 'utf8', timeout: 50000 });
}

const repo = resolve(import.meta.dir, '../../../..');
const linkChildren = (from: string, to: string, copied: readonly string[] = []) => {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (copied.includes(entry.name)) continue;
    symlinkSync(join(from, entry.name), join(to, entry.name), entry.isDirectory() ? 'dir' : 'file');
  }
};

export function installedCommandFixture(root: string) {
  const prefix = join(root, 'install');
  const pkg = join(prefix, 'versions', 'old', 'node_modules', 'elanous');
  mkdirSync(pkg, { recursive: true });
  linkChildren(repo, pkg, ['src', 'bin', '.git']);
  linkChildren(join(repo, 'bin'), join(pkg, 'bin'), ['elanous.mjs']);
  copyFileSync(join(repo, 'bin', 'elanous.mjs'), join(pkg, 'bin', 'elanous.mjs'));
  linkChildren(join(repo, 'src'), join(pkg, 'src'), ['index.ts', 'cli']);
  copyFileSync(join(repo, 'src', 'index.ts'), join(pkg, 'src', 'index.ts'));
  linkChildren(join(repo, 'src', 'cli'), join(pkg, 'src', 'cli'), ['self-update.ts']);
  copyFileSync(join(repo, 'src', 'cli', 'self-update.ts'), join(pkg, 'src', 'cli', 'self-update.ts'));
  const checkout = join(root, 'checkout');
  mkdirSync(join(checkout, 'scripts'), { recursive: true });
  writeFileSync(join(checkout, 'scripts', 'install.sh'), '');
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, USERPROFILE: root, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LANG: 'en', NO_COLOR: '1', TERM: 'dumb', NODE_ENV: 'test' };
  const run = (source: string, tty: boolean, dryRun = false, owner?: string) => {
    writeFileSync(join(prefix, 'install.json'), JSON.stringify({ source, version: '1.0.0', owner }));
    const runEnv = owner ? { ...env, ELANOUS_ACTOR: 'sim-test' } : env;
    const bin = join(pkg, 'bin', 'elanous.mjs');
    const args = ['self-update', ...(dryRun ? ['--dry-run'] : [])];
    // script provides a real PTY; the launcher uses the same universe-stamping helper.
    const launcher = join(root, 'pty-launcher.ts');
    const helper = pathToFileURL(join(repo, 'src', 'instance', 'spawn-elanous.ts')).href;
    writeFileSync(launcher, `import { spawnElanousSync } from ${JSON.stringify(helper)};\nconst p = spawnElanousSync(${JSON.stringify(args)}, { bin: ${JSON.stringify(bin)}, stateDir: ${JSON.stringify(join(root, 'state'))}, cwd: ${JSON.stringify(root)}, stdio: 'inherit', timeout: 45000 });\nprocess.exit(p.status ?? 1);\n`);
    const proc = tty
      ? runPty(launcher, root, runEnv)
      : spawnElanousSync(args, { bin, stateDir: join(root, 'state'), cwd: root, env: runEnv, encoding: 'utf8', timeout: 45000 });
    const stdout = String(proc.stdout ?? '').replace(/\r\n/g, '\n');
    return { rc: proc.status, stdout: tty && process.platform === 'darwin' ? stdout.replace(/^\^D\x08\x08/, '') : stdout, stderr: String(proc.stderr ?? '').replace(/\r\n/g, '\n'), error: proc.error?.message ?? null };
  };
  return { run, checkout, prefix };
}
