// Ten real mission checkout scripts share a local Git remote. A Git wrapper detects overlapping mutations.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHECKOUT-ONE-AT-A-TIME-PROOF',
  title: 'Fleet checkout serializes simultaneous launches',
  async run(ctx) {
    const root = ctx.universeRoot, remote = join(root, 'origin'), repo = join(root, 'fleet'), bin = join(root, 'bin');
    mkdirSync(remote); mkdirSync(bin);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
    git(remote, 'init', '-q', '-b', 'main');
    writeFileSync(join(remote, 'file'), 'available object\n');
    git(remote, 'add', 'file'); git(remote, 'commit', '-q', '-m', 'initial');
    git(root, 'clone', '-q', remote, repo);
    // Advance origin without changing the file checked below: the clone must fetch the new tree.
    writeFileSync(join(remote, 'new-file'), 'new remote object\n');
    git(remote, 'add', 'new-file'); git(remote, 'commit', '-q', '-m', 'advance origin');
    // A local outside device: slow repository mutations and record concurrent entry, while still running real Git.
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const wrapper = join(bin, 'git');
    writeFileSync(wrapper, `#!/bin/sh
# Git global options may precede the subcommand.
for arg in "$@"; do
  case "$arg" in
    fetch|checkout|worktree) command=$arg; break ;;
  esac
done
if [ -n "$command" ]; then
  if ! mkdir "$SIM_FETCH_ACTIVE" 2>/dev/null; then echo "overlap: $command" >> "$SIM_OVERLAP"; exit 1; fi
  echo "$command" >> "$SIM_COMMANDS"
  sleep 0.2
  ${JSON.stringify(realGit)} "$@"; rc=$?
  rmdir "$SIM_FETCH_ACTIVE"
  exit "$rc"
fi
exec ${JSON.stringify(realGit)} "$@"
`);
    chmodSync(wrapper, 0o755);
    const policy = loadFleetConductorPolicy();
    const configured = { ...policy, placement: { ...policy.placement, remoteRepo: repo, repoUrl: remote } };
    const script = fleetMissionCheckoutScript(configured, null, join(root, 'no-mirror'));
    const lock = `${repo}.checkout-lock`;
    const overlap = join(root, 'overlap'), active = join(root, 'active');
    const commands = join(root, 'commands');
    const env = { ...process.env, SIM_COMMANDS: commands, PATH: `${bin}:${process.env.PATH}`, SIM_FETCH_ACTIVE: active, SIM_OVERLAP: overlap, GIT_TERMINAL_PROMPT: '0' };
    const launch = (i: number) => new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
      const work = join(root, `mission-${i}`); mkdirSync(work);
      const child = spawn('sh', ['-c', `w=$1\n${script}`, 'launch', work], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = ''; child.stderr.on('data', chunk => { stderr += String(chunk); });
      child.on('error', reject); child.on('close', code => resolve({ code, stderr }));
    });
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => launch(i)));
    assert.equal(existsSync(overlap), false, `expected no overlapping repository mutations; observed ${existsSync(overlap) ? readFileSync(overlap, 'utf8').trim() : 'none'}`);
    assert.deepEqual(results.map(r => r.code), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], JSON.stringify(results));
    assert.equal(existsSync(overlap), false, existsSync(overlap) ? readFileSync(overlap, 'utf8') : '');
    assert.equal(existsSync(lock), false);
    const seen = readFileSync(commands, 'utf8').trim().split('\n');
    for (const command of ['fetch', 'checkout', 'worktree']) assert.ok(seen.includes(command), `expected ${command} to run; observed ${seen.join(', ')}`);
    for (let i = 0; i < 10; i++) assert.equal(readFileSync(join(root, `mission-${i}`, 'tree', 'new-file'), 'utf8'), 'new remote object\n');
    for (let i = 0; i < 10; i++) assert.equal(readFileSync(join(root, `mission-${i}`, 'tree', 'file'), 'utf8'), 'available object\n');
    // Model a dead holder, then take over after the documented expiry.
    mkdirSync(lock);
    const old = new Date(Date.now() - 17 * 60_000); utimesSync(lock, old, old);
    const recovered = await launch(10);
    assert.equal(recovered.code, 0, recovered.stderr);
    assert.equal(existsSync(lock), false);
    ctx.recorder.event('checkout-launches', { started: results.length, staleLockRecovered: true });
    return { ok: true };
  },
}];
