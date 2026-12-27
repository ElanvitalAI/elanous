import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedGateMirror, type MirrorRun } from '../../../guardian/heal-gate-mirror.js';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { PROBES, loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { parseProbe } from '../../../kit/host-readiness/index.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { recordWorldEvents, resourceLedgerPath, readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';

// Synthetic events enter the scheduled sanity tick. Only SSH/SCP transport is replaced;
// bundle creation, receive permissions, fetch, push and the production probe use real git.
// proc-lifecycle: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a:
// this scene restores a repository, not a process lifecycle. Commands are deadline bounded.
test('GATE-MIRROR-SEED-DOOR: RED → bundle repair → measured GREEN; hooks and stale evidence stay closed', async () => {
  // realpath: macOS /tmp is a symlink and the seed door refuses symlinked ancestors.
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'mirror-door-proof-'));
  const home = join(root, 'worker'), repo = join(root, 'repo'), state = join(root, 'state');
  const mirror = join(home, 'mirror/elanous-agent.git'), host = 'synthetic-worker';
  const ledger = resourceLedgerPath(state), now = new Date();
  const bin = join(root, 'bin');
  for (const path of [home, repo, state, bin]) mkdirSync(path, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, TMPDIR: root, GIT_SSH_COMMAND: join(bin, 'ssh'), GIT_SSH_VARIANT: 'ssh' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  writeFileSync(join(bin, 'ssh'), '#!/bin/bash\ncd "$HOME" && exec bash -c "${@: -1}"\n', { mode: 0o755 });
  function shell(cmd: string, args: string[]) {
    const r = spawnSync(cmd, args, { env, encoding: 'utf8' });
    if (r.status !== 0) throw Error(r.stderr || 'Command failed: ' + cmd);
    return r.stdout;
  }
  const git = (...args: string[]) => shell('git', ['-C', repo, ...args]).trim();
  let transfers = 0;
  const run: MirrorRun = async (cmd, args) => {
    if (cmd === 'ssh') return shell('bash', ['-c', args.at(-1)!]);
    if (cmd === 'scp') {
      transfers++;
      copyFileSync(args.at(-2)!, args.at(-1)!.slice(host.length + 1));
      return '';
    }
    return shell(cmd, args);
  };
  const probe = () => spawnSync('bash', ['-c', 'R=' + JSON.stringify(repo) + '; ' + resourceProbes.find(s => s.includes('gate_mirror=ok'))], { env, encoding: 'utf8' }).stdout.trim();
  const event = (at: string) => recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'SIM',
    actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
      meta: { registryState: 'active', registryHealth: 'ready', roles: ['gate'], tags: ['role:gate', 'billing:spot'],
        readiness: { at, verdict: 'ready', failed: [], passed: ['base', 'gate_role', 'gate_runtime', 'pty_spawn', 'data_disk'] } } } }], ledger);
  const tick = () => sanityTick({ root: state, ledger, now, apply: true, scheduled: true,
    io: { stateRoot: state, policy: loadIncidentPolicy().policy! }, panes: () => [],
    federation: () => ({ hosts: [host], seats: {}, path: join(state, 'federation.yaml') }),
    repair: { busy: () => false, mirror: h => seedGateMirror(h, { run, repo, mirror: '~/mirror/elanous-agent.git' }) } });
  try {
    git('init', '-qb', 'main');
    env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = new Date(Date.now() - 8 * 3600_000).toISOString();
    git('-c', 'user.name=SIM', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', 'old');
    const old = git('rev-parse', 'HEAD');
    delete env.GIT_AUTHOR_DATE; delete env.GIT_COMMITTER_DATE;
    git('-c', 'user.name=SIM', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', 'seed');
    const sha = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', sha);
    event(now.toISOString());
    expect(probe()).toBe('');
    expect((await tick()).errors).toEqual([]);
    expect(transfers).toBe(1);
    expect(probe()).toContain('gate_mirror=ok');
    expect(shell('git', ['--git-dir=' + mirror, 'rev-parse', 'main']).trim()).toBe(sha);
    expect(shell('git', ['--git-dir=' + mirror, 'for-each-ref', 'refs/elanous/readiness']).trim()).toBe('');
    expect(readFileSync(join(state, 'host-registry/heal.jsonl'), 'utf8')).toContain('mirror-seeded; awaiting readiness sweep');
    // Eight hours idle: fetch has no remote and succeeds without changing main.
    shell('git', ['--git-dir=' + mirror, 'update-ref', 'refs/heads/main', old]);
    shell('git', ['--git-dir=' + mirror, 'fetch']);
    expect(shell('git', ['--git-dir=' + mirror, 'rev-parse', 'main']).trim()).toBe(old);
    const judge = PROBES.probeGateMirror as Exclude<typeof PROBES[string], 'base'>;
    const policy = loadReadinessContract();
    const ctx = { hqVersion: null, maxPatchLag: policy.maxPatchLag, mirrorMaxMainAgeS: policy.mirrorMaxMainAgeS };
    const stale = judge(parseProbe(probe()), ctx);
    expect(stale.ok).toBe(false);
    expect(stale.value).toContain(old);
    expect(stale.value).toContain('age 288');
    expect(judge({ gate_mirror: 'ok' }, ctx).ok).toBe(false);
    rmSync(join(state, 'host-registry/sanity.json'));
    expect((await tick()).errors).toEqual([]);
    expect(shell('git', ['--git-dir=' + mirror, 'rev-parse', 'main']).trim()).toBe(sha);
    expect(judge(parseProbe(probe()), ctx).ok).toBe(true);
    // The repair cannot declare readiness on its own.
    const measured = foldWorld(readResourceLedger(ledger), now).actors.find(a => a.id === 'host:' + host)!.meta.readiness as { passed: string[] };
    expect(measured.passed).not.toContain('gate_mirror');
    chmodSync(join(mirror, 'objects'), 0o500);
    await seedGateMirror(host, { run, repo, mirror: '~/mirror/elanous-agent.git' });
    expect(statSync(join(mirror, 'objects')).mode & 0o200).toBe(0o200);
    expect(probe()).toContain('gate_mirror=ok');
    writeFileSync(join(mirror, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await expect(seedGateMirror(host, { run, repo, mirror: '~/mirror/elanous-agent.git' })).rejects.toThrow();
    expect(probe()).not.toContain('gate_mirror=ok');
    expect(existsSync(join(mirror, 'hooks/pre-receive'))).toBe(true);
    // Never repair through a symlink or convert a non-bare directory.
    symlinkSync(mirror, join(home, 'linked.git'));
    await expect(seedGateMirror(host, { run, repo, mirror: '~/linked.git' })).rejects.toThrow();
    mkdirSync(join(home, 'ordinary'));
    writeFileSync(join(home, 'ordinary/keep'), 'keep');
    await expect(seedGateMirror(host, { run, repo, mirror: '~/ordinary' })).rejects.toThrow();
    expect(readFileSync(join(home, 'ordinary/keep'), 'utf8')).toBe('keep');
    expect(readdirSync(root).filter(p => p.startsWith('gate-mirror-seed.'))).toEqual([]);
    rmSync(join(state, 'host-registry/sanity.json'));
    event(new Date(0).toISOString());
    const count = transfers;
    await tick();
    expect(transfers).toBe(count);
    // an old report says nothing about the host now: it is named unknown, and no repair starts from it
    expect(JSON.parse(readFileSync(join(state, 'host-registry/sanity.json'), 'utf8')).unknown).toContain('readiness synthetic-worker: Stale report');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
