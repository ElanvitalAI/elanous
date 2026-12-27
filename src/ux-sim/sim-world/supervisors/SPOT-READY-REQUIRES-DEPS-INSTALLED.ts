// Actual onboarding source-tree entry with a disposable local git remote and synthetic installer.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanitizeSourceTree, type SourceTreeExec } from '../../../kit/remote-hand/cloud-vm-ready.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-READY-REQUIRES-DEPS-INSTALLED',
  title: 'Spot source readiness rejects missing native dependencies and rechecks installation',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home'); const origin = join(ctx.universeRoot, 'origin');
    mkdirSync(home, { recursive: true }); mkdirSync(origin, { recursive: true });
    const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'config') };
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git(origin, 'init', '-b', 'main'); git(origin, 'config', 'user.email', 'sim@example.invalid'); git(origin, 'config', 'user.name', 'Simulation');
    writeFileSync(join(origin, 'bun.lock'), 'fixture\n'); writeFileSync(join(origin, '.gitignore'), 'node_modules/\n');
    git(origin, 'add', '.'); git(origin, 'commit', '-m', 'fixture');
    const head = git(origin, 'rev-parse', 'HEAD');
    const repo = join(home, 'repo'); git(home, 'clone', origin, repo);
    const mirror = join(home, 'mirror'); git(home, 'clone', '--bare', origin, mirror);
    git(home, 'config', '--global', `url.${mirror}.insteadOf`, origin);
    writeFileSync(join(repo, '.git', 'elanous-source-tree-managed'), '');
    const bin = join(home, '.bun', 'bin'); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
    const installer = join(bin, 'bun');
    writeFileSync(installer, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    mkdirSync(join(repo, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', '.bin', 'tsc'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(repo, 'node_modules', '.stamp'), createHash('sha256').update('fixture\n').digest('hex') + '\n');
    const policy = { checkout: 'repo', origin, maxBehindMinutes: 60, lockFile: 'bun.lock', installStamp: 'node_modules/.stamp' };
    const run: SourceTreeExec = (_host, script, args) => {
      const r = spawnSync('bash', ['-s', '--', ...args], { input: script, env: { ...env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 30000 });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    };
    const missing = sanitizeSourceTree('spot-sim', 'darwin', policy, run, head);
    if (missing.ok || missing.detail !== 'node-pty-load-failed') return { ok: false, diff: `missing node-pty admitted: ${JSON.stringify(missing)}` };
    const failedInstall = sanitizeSourceTree('spot-sim', 'linux', policy, run, head);
    if (failedInstall.ok) return { ok: false, diff: `failed installer admitted: ${JSON.stringify(failedInstall)}` };
    writeFileSync(installer, '#!/bin/sh\nmkdir -p node_modules/.bin node_modules/node-pty\nprintf "module.exports = {}\\n" > node_modules/node-pty/index.js\nprintf "#!/bin/sh\\nexit 0\\n" > node_modules/.bin/tsc\nchmod +x node_modules/.bin/tsc\n', { mode: 0o755 });
    const repaired = sanitizeSourceTree('spot-sim', 'linux', policy, run, head);
    ctx.recorder.event('spot-ready.dependencies', { missing, failedInstall, repaired });
    return repaired.ok && repaired.remediated ? { ok: true } : { ok: false, diff: `repair not verified: ${JSON.stringify(repaired)}` };
  },
}];
