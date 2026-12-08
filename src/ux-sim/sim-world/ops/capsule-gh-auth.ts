import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-GH-AUTH',
  title: 'Capsule fetches GitHub promisor objects over SSH',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = join(root, 'home');
    const source = join(root, 'upstream');
    const bare = join(home, 'hq.git');
    const capsule = join(root, 'capsule');
    const trace = join(root, 'ssh.trace');
    const socket = join(root, 'agent');
    const ssh = join(root, 'ssh-fixture');
    for (const dir of [home, source, capsule]) mkdirSync(dir);
    const env = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'file:ssh',
      GIT_SSH: ssh,
      GIT_SSH_VARIANT: 'simple',
      SSH_AUTH_SOCK: socket,
      SIM_UPSTREAM: source,
      SIM_SSH_TRACE: trace,
    } as unknown as NodeJS.ProcessEnv;
    writeFileSync(ssh, `#!/bin/sh
set -eu
test -S "$SSH_AUTH_SOCK"
test "$#" = 2
test "$1" = git@github.com
test "$2" = "git-upload-pack '/joosung80/elanous-agent.git'"
printf 'ssh\n' >> "$SIM_SSH_TRACE"
exec git upload-pack "$SIM_UPSTREAM"
`, { mode: 0o700 });
    const git = (cwd: string, ...args: string[]) => {
      const result = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: 10_000 });
      if (result.status !== 0) throw new Error(`Fixture git ${args[0]} failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    git(source, 'init', '-q', '-b', 'main');
    git(source, 'config', 'uploadpack.allowFilter', 'true');
    git(source, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    git(source, 'config', 'user.name', 'SimKit');
    git(source, 'config', 'user.email', 'sim@example.invalid');
    git(source, 'commit', '--allow-empty', '-qm', 'Initial main');
    git(root, 'clone', '-q', '--bare', '--no-local', '--filter=blob:none', source, bare);
    git(bare, 'remote', 'set-url', 'origin', 'https://github.com/joosung80/elanous-agent.git');
    git(bare, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
    const originalConfig = readFileSync(join(bare, 'config'), 'utf8');
    writeFileSync(join(source, 'promised.txt'), 'GitHub fixture blob\n');
    git(source, 'add', 'promised.txt');
    git(source, 'commit', '-qm', 'Advance main with a promised blob');
    const blob = git(source, 'rev-parse', 'HEAD:promised.txt');
    const packets = join(root, 'git-packets.trace');

    const agent = Bun.listen({ unix: socket, socket: { data() {} } });
    try {
      const result = spawnSync('sh', ['-eu', '-c', [
        'test -z "${GH_TOKEN:-}${GITHUB_TOKEN:-}"',
        'w=$1',
        fleetMissionCheckoutScript(loadFleetConductorPolicy(), null, '~/hq.git'),
        'git fetch -q origin main',
        'git show FETCH_HEAD:promised.txt',
      ].join('\n'), 'capsule', capsule], {
        cwd: root, env: { ...env, GIT_TRACE_PACKET: packets }, encoding: 'utf8', timeout: 20_000,
      });
      const sshCalls = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n') : [];
      const authRoute = sshCalls.includes('ssh') ? 'ssh' : 'none';
      const noCredentialFiles = readdirSync(home).sort().join(',') === 'fleet-repo,hq.git'
        && readFileSync(join(bare, 'config'), 'utf8') === originalConfig;
      const checkedOutBlob = join(capsule, 'tree', 'promised.txt');
      const worktreeBlob = existsSync(checkedOutBlob) ? readFileSync(checkedOutBlob, 'utf8') : '';
      const fetchedPromisorBlob = existsSync(packets)
        && new RegExp(`fetch> want ${blob}\\b`).test(readFileSync(packets, 'utf8'));
      ctx.recorder.event('capsule.github-auth', { authRoute, exit: result.status, fetchedPromisorBlob, noCredentialFiles });
      ctx.recorder.event('simkit.metric', { sshAuthenticated: authRoute === 'ssh' ? 1 : 0 });
      if (result.status !== 0 || /could not read Username/i.test(result.stderr) || !noCredentialFiles
          || authRoute !== 'ssh' || !fetchedPromisorBlob
          || worktreeBlob !== 'GitHub fixture blob\n' || result.stdout !== 'GitHub fixture blob\n') {
        return { ok: false, reason: 'Expected worktree creation, promisor retrieval and main fetch over SSH without credential files',
          diff: JSON.stringify({ exit: result.status, stderr: result.stderr, authRoute, fetchedPromisorBlob, noCredentialFiles, worktreeBlob, fetchedBlob: result.stdout }) };
      }
      return { ok: true };
    } finally {
      agent.stop(true);
    }
  },
}];
