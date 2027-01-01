import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { laneBlocks, loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';

// Real actuator entry; only the remote transport/package manager are synthetic.
// No process-lifecycle changes: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a.
test('current image: frozen install and native load must succeed; policy Git identity enables prepare', () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-deps-'));
  const bin = join(root, '.bun/bin'), repo = join(root, 'repo');
  const env = { ...process.env, HOME: root, PATH: bin + ':' + process.env.PATH, NODE_PATH: join(root, 'ambient'), ELANOUS_CLOUD_CLI_DIR: '', GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { env, encoding: 'utf8', cwd: root });
  try {
    mkdirSync(bin, { recursive: true });
    // An ambient copy must never mask a broken native module in the checkout.
    mkdirSync(join(root, 'ambient/node-pty'), { recursive: true });
    writeFileSync(join(root, 'ambient/node-pty/index.js'), 'module.exports = {};\n');
    expect(run('git', ['init', '-q', repo]).status).toBe(0);
    writeFileSync(join(repo, 'package.json'), '{}');
    expect(run('git', ['-C', repo, 'add', 'package.json']).status).toBe(0);
    expect(run('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'fixture']).status).toBe(0);
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash
case "\${@: -1}" in
  "eln --version") echo "1.0.0 ${'a'.repeat(40)}";;
  "unshare -rn true"*) exit 0;;
  *) exec bash -c "\${@: -1}";;
esac`, { mode: 0o755 });
    writeFileSync(join(bin, 'bun'), `#!/bin/bash
echo "$*" >> "$HOME/install.log"
if [ "$1" = install ]; then
  [ ! -e "$HOME/fail-install" ] || exit 1
  touch "$HOME/installed"
else
  [ -e "$HOME/installed" ] || exit 1
  mkdir -p node_modules/node-pty
  if [ -e "$HOME/fail-native" ]; then
    echo '{"exports":"./missing.js"}' > node_modules/node-pty/package.json
    exit 0
  fi
  rm -f node_modules/node-pty/package.json
  if [ -e "$HOME/broken-native" ]; then
    echo 'throw new Error("native load failed")' > node_modules/node-pty/index.js
  else
    echo 'module.exports = {}' > node_modules/node-pty/index.js
  fi
fi`, { mode: 0o755 });
    const args = ['version', 'synthetic', JSON.stringify({ repoPaths: ['repo'], nativePackages: ['node-pty@1.0.0'], // asked for by exact version since 12-25

      gitIdentity: loadSpotPolicy().onboard.gitIdentity })];
    const actuator = () => run('bash', [resolve(import.meta.dir, '../../../../scripts/res/spot-actuator.sh'), ...args]);
    writeFileSync(join(root, 'fail-install'), '');
    expect(actuator().status).not.toBe(0);
    rmSync(join(root, 'fail-install'));
    writeFileSync(join(root, 'fail-native'), '');
    expect(actuator().status).not.toBe(0);
    rmSync(join(root, 'fail-native'));
    writeFileSync(join(root, 'broken-native'), '');
    expect(actuator().status).not.toBe(0);
    rmSync(join(root, 'broken-native'));
    const result = actuator();
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    expect(readFileSync(join(root, 'install.log'), 'utf8')).toContain('install --frozen-lockfile');
    for (const [key, value] of Object.entries(loadSpotPolicy().onboard.gitIdentity!))
      expect(run('git', ['-C', repo, 'config', 'user.' + key]).stdout.trim()).toBe(value);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('GUARDIAN withholds readiness until HEAL repair is remeasured; missing identity excludes prepare', async () => {
  const policy = loadReadinessPolicy(), now = new Date(), ms = +now;
  const host: HostFact = { host: 'synthetic', source: 'ledger', state: 'active', hq: false, paid: true,
    paidApproved: true, tags: ['billing:spot', 'role:gate'], roles: ['gate'], health: 'healthy',
    priority: 0, ncpu: 8, note: null };
  for (const repaired of [false, true]) {
    let probes = 0;
    const actions: string[] = [];
    const written: ReadinessRow[] = [];
    const report = await sweepReadiness({ policy, now: () => now, done: null, hosts: [host], tipEpoch: ms / 1000,
      ssh: async () => {
        const ok = probes++ > 0 && repaired;
        const data = { epoch: ms / 1000, head_epoch: ms / 1000, node: 'v' + policy.nodeMinMajor + '.0.0',
          bun: 'ok', git: 'ok', tailnet: 'ok', repo: '/synthetic/repo', modules: '/synthetic/repo',
          native: ok ? 'ok' : 'fail:node-pty', pty_spawn: ok ? 'ok' : 'missing:node-pty', gate_mirror: ok ? 'ok' : 'failed', git_identity: 'missing',
          disk_free_kb: policy.minFreeGb * 1048576, root_free_kb: policy.minFreeGb * 1048576, mem_total_kb: policy.minTotalGb * 1048576 };
        return { status: 0, stdout: Object.entries(data).map(([k, v]) => `${k}=${v}`).join('\n'), stderr: '', startMs: ms, endMs: ms };
      }, apply: async action => { actions.push(action); return repaired; }, writeRows: rows => {
        written.push(...rows.map(r => r.row));
        return rows.length;
      } });
    expect(written).toHaveLength(1);
    expect(written[0]!.verdict).toBe(repaired ? 'ready' : 'not-ready');
    expect(laneBlocks({ passed: written[0]!.passed ?? [] }, 'release-prepare', loadReadinessContract())).toContain('git_identity');
    expect(actions).toContain('spot-kit');
    expect(probes).toBe(2);
    expect(report.results[0]!.outcome).toBe(repaired ? 'ready' : 'not-ready');
    if (!repaired) expect(report.results[0]!.actions).toContain('verification:failed');
  }
});
