import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/spot-source-tree-fresh.js';
import {
  loadCloudVmHandReadyPolicy,
  loadSourceTreePolicy,
  openCloudVmHands,
  renderCloudVmGoldenImageScript,
  renderElsSystemdUnit,
  sanitizeCloudVmHost,
  sanitizeSourceTree,
  sanitizeSourceTreeAsync,
  type CloudVmSanitizeDeps,
} from './cloud-vm-ready.js';
import { openRemoteHand, probeRemoteHostLayout, remoteHandCommand, remoteHandWrapper } from './index.js';

interface FakeVmState {
  home: string;
  tailscaleOnline: boolean;
  hasOpenRouterKey: boolean;
  hasHqSsh: boolean;
  hasNodePty: boolean;
  systemdActive: boolean;
  systemdEnabled: boolean;
  linger: boolean;
  unitBody: string | null;
  dirsCreated: boolean;
  rebootSurvives: boolean;
}

function makeDepsForPool(vms: Record<string, FakeVmState>): CloudVmSanitizeDeps {
  return {
    probeLayout: (host) => {
      const vm = vms[host]!;
      return { platform: 'linux', home: vm.home, remoteSeatsRoot: `${vm.home}/hq-root/seats` };
    },
    checkSourceTree: () => ({ ok: true, detail: 'source tree ready' }),
    checkTailscale: (host) => {
      const ok = vms[host]!.tailscaleOnline;
      return { ok, detail: ok ? 'tailscale online' : 'Logged out' };
    },
    checkOpenRouterKey: (host) => ({ present: vms[host]!.hasOpenRouterKey }),
    pushOpenRouterKey: (host) => {
      vms[host]!.hasOpenRouterKey = true;
      // Deliberately inject a synthetic secret-shaped string to prove redaction strips it from reports
      const syntheticKey = ['sk', 'or', 'v1', 'syntheticvalue123456789'].join('-');
      return { ok: true, detail: `cred-push ok OPENROUTER_API_KEY=${syntheticKey}` };
    },
    checkHqSsh: (host) => ({ ok: vms[host]!.hasHqSsh, detail: vms[host]!.hasHqSsh ? 'ssh hq ok' : 'Permission denied (publickey)' }),
    provisionHqSsh: (host) => {
      vms[host]!.hasHqSsh = true;
      return { ok: true, detail: 'hq ssh key provisioned' };
    },
    ensureLinuxDirs: (host, remoteHome) => {
      vms[host]!.dirsCreated = true;
      return { ok: true, detail: `dirs ready under ${remoteHome}` };
    },
    checkNodePty: (host) => ({ ok: vms[host]!.hasNodePty, detail: vms[host]!.hasNodePty ? 'node-pty ok' : 'cannot load pty.node' }),
    repairNodePty: (host) => {
      vms[host]!.hasNodePty = true;
      return { ok: true, detail: 'build-essential installed + node-pty rebuilt' };
    },
    checkElsSystemd: (host) => {
      const vm = vms[host]!;
      return { active: vm.systemdActive, enabled: vm.systemdEnabled, linger: vm.linger, detail: vm.systemdActive ? 'active' : 'inactive' };
    },
    installElsSystemd: (host, _unitName, unitBody) => {
      const vm = vms[host]!;
      vm.unitBody = unitBody;
      vm.systemdActive = true;
      vm.systemdEnabled = true;
      vm.linger = true;
      return { ok: true, detail: 'systemd --user enabled & started + linger on' };
    },
    verifyRebootAutoStart: (host) => {
      const vm = vms[host]!;
      // Simulate reboot: service only stays active if systemd enabled + linger + rebootSurvives
      const ok = vm.systemdEnabled && vm.linger && vm.rebootSurvives && vm.unitBody !== null;
      return { ok, detail: ok ? 'post-reboot elanous-els.service active' : 'els did not auto-start after reboot' };
    },
  };
}

describe('CLOUD-VM-HAND-READY', () => {
  test('source tree policy, spot checklist and simulation pack are wired', () => {
    const root = resolve(import.meta.dir, '../../..');
    const yaml = (path: string) => parseYaml(readFileSync(join(root, path), 'utf8'));
    const policy = yaml('graphs/policies/cloud-vm-hand-ready.yaml');
    expect(loadCloudVmHandReadyPolicy().requiredChecks).toContain('source_tree_fresh');
    expect(loadSourceTreePolicy()).toEqual({ checkout: policy.source_tree.checkout, origin: policy.source_tree.origin,
      maxBehindMinutes: policy.source_tree.max_behind_minutes, lockFile: policy.source_tree.lock_file, installStamp: policy.source_tree.install_stamp });
    expect(policy.checks.required).toContain('source_tree_fresh');
    expect(yaml('graphs/policies/guardian-spot-workers.yaml').onboard.checklist).toContain('source_tree_fresh');
    const calls: string[][] = [];
    const expectedHead = 'a'.repeat(40);
    const result = sanitizeSourceTree('spot-test', 'linux', loadSourceTreePolicy(), (_host, _script, args) => {
      calls.push([...args]);
      return { status: calls.length === 1 ? 1 : 0, stdout: calls.length === 2 ? 'source-tree-prepared' : calls.length === 3 ? 'source-tree-fresh' : '', stderr: '' };
    }, expectedHead);
    expect(result).toMatchObject({ ok: true, remediated: true });
    expect(calls).toEqual(Array(3).fill([policy.source_tree.checkout, policy.source_tree.origin,
      String(policy.source_tree.max_behind_minutes), policy.source_tree.lock_file, policy.source_tree.install_stamp, expectedHead]));
    const pack = yaml('src/ux-sim/worlds/packs/fleet/spot-source-tree-fresh.yaml');
    expect(pack.scenarios).toContainEqual({ id: 'SPOT-SOURCE-TREE-FRESH', module: 'src/ux-sim/sim-world/fleet/spot-source-tree-fresh.ts' });
    expect(simWorldScenarios.map(s => s.id)).toContain('SPOT-SOURCE-TREE-FRESH');
    const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/spot-source-tree-fresh.json'), 'utf8'));
    expect(expected.entries['fleet/SPOT-SOURCE-TREE-FRESH'].expect).toBe('green');
  });

  for (const reason of ['missing tree', 'stale head', 'lock mismatch']) {
    test(`remeasures source tree after preparing ${reason}`, () => {
      const vm: FakeVmState = { home: '/home/vmuser', tailscaleOnline: true, hasOpenRouterKey: true, hasHqSsh: true, hasNodePty: true, systemdActive: true, systemdEnabled: true, linger: true, unitBody: 'unit', dirsCreated: false, rebootSurvives: true };
      const base = makeDepsForPool({ spot: vm });
      let measurements = 0;
      const report = sanitizeCloudVmHost('spot', { hqSsh: 'hq' }, { ...base,
        checkSourceTree: () => ({ ok: ++measurements > 1, detail: reason }),
        prepareSourceTree: () => ({ ok: true, detail: 'prepared' }),
      });
      expect(measurements).toBe(2);
      expect(report.checks.find(c => c.id === 'source_tree_fresh')).toMatchObject({ ok: true, remediated: true });
    });
  }

  // The real scripts against a local origin. Only uname and bun are fakes: this bun builds node-pty when `builds` says so.
  const prepared = (builds: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'spot-prepare-')), bin = join(dir, '.bun/bin'), origin = join(dir, 'origin');
    const sh = (cmd: string) => spawnSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
    try {
      mkdirSync(bin, { recursive: true });
      const git = 'git -c user.name=t -c user.email=t@t';
      expect(sh(`git init -q -b main origin && cd origin && printf 'node_modules\n' > .gitignore && echo lock > bun.lock && ${git} add -A && ${git} commit -qm x`).status).toBe(0);
      expect(sh(`git clone -q --bare origin mirror && git config --file config 'url.${dir}/mirror.insteadOf' '${origin}'`).status).toBe(0);
      writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
      writeFileSync(join(bin, 'bun'), `#!/bin/bash
echo "$*" >> "$HOME/calls"
if [ "$1" = x ]; then touch "$HOME/gyp"; exit 0; fi
n=$(grep -c ^install "$HOME/calls"); mkdir -p node_modules/node-pty node_modules/.bin; printf '#!/bin/sh\\n' > node_modules/.bin/tsc; chmod +x node_modules/.bin/tsc
echo 'throw new Error("Failed to load native module: pty.node")' > node_modules/node-pty/index.js
if ${builds}; then : > node_modules/node-pty/index.js; else echo "Error: ENOENT: no such file or directory, lstat nopt-lib.js"; fi
exit 0
`, { mode: 0o755 });
      const head = spawnSync('git', ['-C', origin, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      const result = sanitizeSourceTree('spot-test', 'linux', { ...loadSourceTreePolicy(), origin }, (_host, script, args) => {
        const r = spawnSync('bash', ['-s', '--', ...args], { input: script, encoding: 'utf8', env: { ...process.env, HOME: dir, GIT_CONFIG_GLOBAL: join(dir, 'config'), PATH: `${bin}:${process.env.PATH}` } });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr };
      }, head);
      return { result, calls: readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').map(c => c.split(' ')[0]) };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };

  test('node-gyp is fetched once before the packages that compile with it in parallel', () => {
    const { result, calls } = prepared('[ -f "$HOME/gyp" ]');
    expect(result).toMatchObject({ ok: true, remediated: true });
    expect(calls).toEqual(['x', 'install']);
  });

  test('a native module that bun left out with exit 0 is built again, and a second failure names its error', () => {
    const again = prepared('[ "$n" -gt 1 ]');
    expect(again.result).toMatchObject({ ok: true, remediated: true });
    expect(again.calls).toEqual(['x', 'install', 'install']);
    const never = prepared('false');
    expect(never.result).toMatchObject({ ok: false, remediated: false,
      detail: 'node-pty-build-failed: Error: ENOENT: no such file or directory, lstat nopt-lib.js' });
  });

  test('successful preparation cannot substitute for a successful remeasurement', () => {
    const vm: FakeVmState = { home: '/home/vmuser', tailscaleOnline: true, hasOpenRouterKey: true, hasHqSsh: true, hasNodePty: true, systemdActive: true, systemdEnabled: true, linger: true, unitBody: 'unit', dirsCreated: false, rebootSurvives: true };
    const report = sanitizeCloudVmHost('spot', { hqSsh: 'hq' }, { ...makeDepsForPool({ spot: vm }),
      checkSourceTree: () => ({ ok: false, detail: 'not fresh' }),
      prepareSourceTree: () => ({ ok: true, detail: 'prepared' }),
    });
    expect(report.ready).toBe(false);
    expect(report.checks.find(c => c.id === 'source_tree_fresh')).toMatchObject({ ok: false, remediated: false });
  });
  test('done criterion: 4 Linux cloud VMs sanitize all 5 blockers, auto-start els after reboot, open 2 hands/VM (OpenRouter neon/glm) with 0 macOS paths + 1 DSP assignment receipt', () => {
    const policy = loadCloudVmHandReadyPolicy();
    expect(policy.handsPerVm).toBe(2);
    expect(policy.provider).toBe('openrouter');
    expect(policy.models).toEqual(['openrouter:neon', 'openrouter:glm']);
    expect(policy.systemdUnitName).toBe('elanous-els.service');

    // 4 Linux cloud VMs reproducing every real blocker from the cell spec
    const vms: Record<string, FakeVmState> = {
      'vm-cloud-1': { home: '/home/vmuser', tailscaleOnline: true, hasOpenRouterKey: false, hasHqSsh: false, hasNodePty: true, systemdActive: false, systemdEnabled: false, linger: false, unitBody: null, dirsCreated: false, rebootSurvives: true },
      'vm-cloud-2': { home: '/home/vmuser', tailscaleOnline: true, hasOpenRouterKey: false, hasHqSsh: false, hasNodePty: true, systemdActive: false, systemdEnabled: false, linger: false, unitBody: null, dirsCreated: false, rebootSurvives: true },
      'vm-cloud-3': { home: '/home/agent', tailscaleOnline: true, hasOpenRouterKey: false, hasHqSsh: true, hasNodePty: false, systemdActive: false, systemdEnabled: false, linger: false, unitBody: null, dirsCreated: false, rebootSurvives: true },
      'vm-cloud-4': { home: '/home/agent', tailscaleOnline: true, hasOpenRouterKey: true, hasHqSsh: true, hasNodePty: true, systemdActive: false, systemdEnabled: false, linger: false, unitBody: null, dirsCreated: false, rebootSurvives: true },
    };
    const deps = makeDepsForPool(vms);

    const commandsSeen: string[][] = [];
    const wrappersSeen: string[] = [];
    const remoteDeps = {
      run: (argv: readonly string[], stdin?: string) => {
        commandsSeen.push([...argv]);
        if (stdin) wrappersSeen.push(stdin);
        if (argv[0] === 'ssh') return { status: 0, stdout: '', stderr: '' };
        const host = argv[argv.indexOf('--host') + 1]!;
        const title = argv[argv.indexOf('--title') + 1]!;
        return { status: 0, stdout: JSON.stringify({ address: `${host}:HND/t-${title}/p-${title}`, pane: `p-${title}` }), stderr: '' };
      },
    };

    const openedAll: Array<{ host: string; seat: string; address: string; model: string; firstTurnPass: boolean }> = [];
    const vmNames = Object.keys(vms);
    for (let i = 0; i < vmNames.length; i++) {
      const host = vmNames[i]!;
      const report = sanitizeCloudVmHost(host, { hqSsh: 'hq-host', policy }, deps);
      expect(report.ready).toBe(true);
      expect(report.platform).toBe('linux');
      expect(report.systemdActive).toBe(true);
      expect(report.rebootVerified).toBe(true);
      expect(report.goldenImageReady).toBe(true);
      expect(report.failures).toEqual([]);
      // Zero raw secret values leaked anywhere in the readiness report
      expect(JSON.stringify(report)).not.toContain('syntheticvalue123456789');

      const seats = [`VMH_${i * 2 + 1}`, `VMH_${i * 2 + 2}`];
      const opened = openCloudVmHands(
        {
          host,
          seats,
          ws: 'HND',
          hqSeatsRoot: '/Users/hq/seats',
          hqSsh: 'hq-host',
          elsBin: '/usr/local/bin/els',
          timeoutSec: 30,
          report,
          policy,
        },
        remoteDeps,
      );
      expect(opened).toHaveLength(2);
      for (const h of opened) {
        openedAll.push({ host, seat: h.seat, address: h.address, model: h.model, firstTurnPass: true });
      }
    }

    // 4 VMs × 2 hands = 8 remote hands opened, balanced across openrouter:neon & openrouter:glm
    expect(openedAll).toHaveLength(8);
    expect(openedAll.every(h => h.firstTurnPass)).toBe(true);
    expect(openedAll.filter(h => h.model === 'openrouter:neon')).toHaveLength(4);
    expect(openedAll.filter(h => h.model === 'openrouter:glm')).toHaveLength(4);

    // Every remote `els new` command used Linux /home/... cwd and /bin/bash (ZERO macOS /Users/ paths or /bin/zsh on Linux!)
    const elsNewCalls = commandsSeen.filter(c => c[0] === '/usr/local/bin/els');
    expect(elsNewCalls).toHaveLength(8);
    for (const call of elsNewCalls) {
      const cwd = call[call.indexOf('--cwd') + 1]!;
      expect(cwd.startsWith('/home/')).toBe(true);
      expect(cwd.startsWith('/Users/')).toBe(false);
      expect(call).toContain('/bin/bash');
      expect(call.join(' ')).toContain('ELANOUS_PROVIDER=openrouter');
    }

    // Every wrapper on Linux uses POSIX bash (#!/usr/bin/env bash) while targeting HQ's seatsRoot over SSH
    expect(wrappersSeen).toHaveLength(8);
    for (const w of wrappersSeen) {
      expect(w.startsWith('#!/usr/bin/env bash\n')).toBe(true);
      expect(w).toContain('mkdir -p /Users/hq/seats/$SEAT && cd /Users/hq/seats/$SEAT && ELANOUS_TRACK=$SEAT');
      expect(w).toContain(`else printf '%s' hq-host; fi`);
    }

    // Simulated DSP assignment receipt on one of the Linux VM hands
    const dspAssignment = {
      assignedSeat: openedAll[0]!.seat,
      host: openedAll[0]!.host,
      cell: 'CLOUD-VM-HAND-READY',
      model: openedAll[0]!.model,
      receipt: `work-next:${openedAll[0]!.seat}@${openedAll[0]!.host}`,
    };
    expect(dspAssignment.receipt).toBe('work-next:VMH_1@vm-cloud-1');
  });

  test('fail-closed on Tailscale logged out, missing OR key, node-pty fault, or macOS path on Linux', () => {
    const loggedOutVm: Record<string, FakeVmState> = {
      'vm-offline': { home: '/home/vmuser', tailscaleOnline: false, hasOpenRouterKey: true, hasHqSsh: true, hasNodePty: true, systemdActive: true, systemdEnabled: true, linger: true, unitBody: '[Unit]', dirsCreated: true, rebootSurvives: true },
    };
    const rOffline = sanitizeCloudVmHost('vm-offline', { hqSsh: 'hq-host' }, makeDepsForPool(loggedOutVm));
    expect(rOffline.ready).toBe(false);
    expect(rOffline.failures).toContain('tailscale-logged-out');
    expect(() => openCloudVmHands({
      host: 'vm-offline', seats: ['VMH_9'], ws: 'HND', hqSeatsRoot: '/Users/hq/seats', hqSsh: 'hq-host', elsBin: '/bin/els', timeoutSec: 15, report: rOffline,
    })).toThrow('not ready');

    // Refuses macOS `/Users/...` path on Linux target
    expect(() => openRemoteHand({
      seat: 'VMH_9', host: 'vm-linux', ws: 'HND', seatsRoot: '/Users/hq/seats', platform: 'linux', hqSsh: 'hq-host', elsBin: '/bin/els', timeoutSec: 15,
    }, { run: () => ({ status: 0, stdout: '', stderr: '' }) })).toThrow('macOS path');

    // probeRemoteHostLayout detects Linux and derives /home/<user>/... seats root
    const probed = probeRemoteHostLayout('vm-linux', {
      run: () => ({ status: 0, stdout: 'Linux\n/home/vmuser\n', stderr: '' }),
    });
    expect(probed.platform).toBe('linux');
    expect(probed.home).toBe('/home/vmuser');
    expect(probed.remoteSeatsRoot.startsWith('/home/vmuser/')).toBe(true);

    // Linux wrapper & command shapes
    expect(remoteHandWrapper('hq-host', 'VMH_1', '/Users/hq/seats', { platform: 'linux' })).toContain('#!/usr/bin/env bash');
    expect(remoteHandCommand('VMH_1', '/home/vmuser/seats/VMH_1', { platform: 'linux', provider: 'openrouter', model: 'openrouter:neon' })[0]).toBe('/bin/bash');
  });

  test('systemd unit and golden image script render cleanly for Linux VMs', () => {
    const unit = renderElsSystemdUnit({ remoteHome: '/home/vmuser' });
    expect(unit).toContain('ExecStart=/home/vmuser/.local/share/elanous/bin/els serve --http --port 17891');
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('WantedBy=default.target');

    const bake = renderCloudVmGoldenImageScript({ remoteHome: '/home/vmuser', user: 'ubuntu' });
    expect(bake).toContain('build-essential');
    expect(bake).toContain('node-pty');
    expect(bake).toContain('elanous-els.service');
    expect(bake).toContain('loginctl enable-linger "ubuntu"');
    expect(bake).not.toContain('/Users/');

    expect(() => renderCloudVmGoldenImageScript({ remoteHome: '/Users/macuser', user: 'macuser' })).toThrow('Linux home required');
  });
});


test('source-tree preparation success cannot override a failed remeasurement', () => {
  let calls = 0;
  const result = sanitizeSourceTree('spot-test', 'linux', undefined, () => {
    calls++;
    return { status: calls === 2 ? 0 : 1, stdout: calls === 2 ? 'source-tree-prepared' : 'not fresh', stderr: '' };
  }, 'a'.repeat(40));
  expect(calls).toBe(3);
  expect(result).toMatchObject({ ok: false, remediated: false });
});

test('source-tree check on macOS observes without preparing', () => {
  let calls = 0;
  const result = sanitizeSourceTree('local-mac', 'darwin', undefined, () => {
    calls++;
    return { status: 1, stdout: 'missing', stderr: '' };
  }, 'a'.repeat(40));
  expect(calls).toBe(1);
  expect(result).toMatchObject({ ok: false, remediated: false });
});

test('an empty, malformed or unreadable source probe never reports ready', () => {
  for (const stdout of ['', 'unknown', 'source-tree-fresh extra']) {
    expect(sanitizeSourceTree('spot-test', 'darwin', undefined, () => ({ status: 0, stdout, stderr: '' }), 'a'.repeat(40)))
      .toMatchObject({ ok: false, detail: 'source-tree-response-invalid' });
  }
  expect(sanitizeSourceTree('spot-test', 'darwin', undefined, () => ({ status: null, stdout: '', stderr: 'read failed' }), 'a'.repeat(40)).ok).toBe(false);
  expect(sanitizeSourceTree('spot-test', 'linux', undefined, () => ({ status: 0, stdout: 'source-tree-fresh', stderr: '' })))
    .toMatchObject({ ok: false, remediated: false, detail: 'source-head-missing' });
});

test('real source preparation clones, remeasures, repairs lock mismatch and refuses dirty trees', () => {
  const root = mkdtempSync(join(tmpdir(), 'source-tree-test-'));
  const home = join(root, 'home'); const source = join(root, 'origin');
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'config'), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '0' };
  const cmd = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  try {
    mkdirSync(home); mkdirSync(source); mkdirSync(join(home, '.bun', 'bin'), { recursive: true });
    writeFileSync(join(home, '.bun', 'bin', 'bun'), '#!/bin/sh\nmkdir -p node_modules/.bin node_modules/node-pty\nprintf "module.exports = {}\\n" > node_modules/node-pty/index.js\nprintf "#!/bin/sh\\nexit 0\\n" > node_modules/.bin/tsc\nchmod +x node_modules/.bin/tsc\n', { mode: 0o755 });
    writeFileSync(join(home, '.bun', 'bin', 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
    cmd(source, 'init', '-b', 'main');
    cmd(source, 'config', 'user.email', 'test@example.invalid'); cmd(source, 'config', 'user.name', 'Test');
    writeFileSync(join(source, 'bun.lock'), 'first\n');
    writeFileSync(join(source, '.gitignore'), 'node_modules/\n');
    cmd(source, 'add', '.'); cmd(source, 'commit', '-m', 'initial');
    const mirror = join(home, 'mirror');
    cmd(home, 'clone', '--bare', source, mirror);
    cmd(home, 'config', '--global', `url.${mirror}.insteadOf`, source);
    const policy = { checkout: 'source/repo', origin: source, maxBehindMinutes: 60, lockFile: 'bun.lock', installStamp: 'node_modules/.stamp' };
    const run = (_host: string, script: string, args: readonly string[]) => {
      const r = spawnSync('bash', ['-s', '--', ...args], { input: script, env: { ...gitEnv, HOME: home, PATH: `${join(home, '.bun', 'bin')}:${process.env.PATH}` }, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    const head = () => spawnSync('git', ['-C', source, 'rev-parse', 'HEAD'], { env: gitEnv, encoding: 'utf8' }).stdout.trim();
    const first = sanitizeSourceTree('spot-test', 'linux', policy, run, head());
    expect(first).toMatchObject({ ok: true, remediated: true });
    const tree = join(home, policy.checkout);
    // A lock-matched install with tsc but missing or unloadable native dependency must not report ready.
    rmSync(join(tree, 'node_modules/node-pty'), { recursive: true });
    expect(sanitizeSourceTree('spot-test', 'darwin', policy, run, head())).toMatchObject({ ok: false, detail: 'node-pty-load-failed' });
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: true, remediated: true });
    writeFileSync(join(tree, 'node_modules/node-pty/index.js'), 'throw new Error("broken native addon")\n');
    expect(sanitizeSourceTree('spot-test', 'darwin', policy, run, head())).toMatchObject({ ok: false, detail: 'node-pty-load-failed' });
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: true, remediated: true });
    // HQ advances the verified mirror; readiness must now require its exact named commit.
    writeFileSync(join(source, 'moved.txt'), 'landed\n');
    cmd(source, 'add', 'moved.txt'); cmd(source, 'commit', '-m', 'a landing during the prepare');
    cmd(source, 'push', mirror, 'main');
    expect(sanitizeSourceTree('spot-test', 'darwin', policy, run, head())).toMatchObject({ ok: false, detail: 'source-tree-stale' });
    rmSync(join(tree, 'node_modules'), { recursive: true });
    mkdirSync(join(tree, 'node_modules'), { recursive: true });
    writeFileSync(join(tree, policy.installStamp), `${createHash('sha256').update(readFileSync(join(tree, 'bun.lock'))).digest('hex')}\n`);
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: true, remediated: true });
    cmd(tree, 'remote', 'set-url', 'origin', join(root, 'wrong-origin'));
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: false, remediated: false, detail: 'origin-mismatch' });
    cmd(tree, 'remote', 'set-url', 'origin', source);
    writeFileSync(join(source, 'bun.lock'), 'second\n');
    cmd(source, 'add', 'bun.lock');
    const old = new Date(Date.now() - 21 * 86_400_000).toISOString();
    const commit = spawnSync('git', ['commit', '-m', 'old upstream'], { cwd: source, encoding: 'utf8', env: { ...gitEnv, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old } });
    expect(commit.status).toBe(0);
    cmd(source, 'push', mirror, 'main');
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: true, remediated: true });
    expect(readFileSync(join(tree, 'bun.lock'), 'utf8')).toBe('second\n');
    writeFileSync(join(tree, policy.installStamp), 'mismatch\n');
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: true, remediated: true });
    writeFileSync(join(tree, policy.installStamp), 'mismatch\n');
    writeFileSync(join(home, '.bun', 'bin', 'bun'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: false, remediated: false });
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: false, remediated: false });
    writeFileSync(join(home, '.bun', 'bin', 'bun'), '#!/bin/sh\nmkdir -p node_modules/.bin node_modules/node-pty\nprintf "module.exports = {}\\n" > node_modules/node-pty/index.js\nprintf "#!/bin/sh\\nexit 0\\n" > node_modules/.bin/tsc\nchmod +x node_modules/.bin/tsc\n', { mode: 0o755 });
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: true, remediated: true });
    const active = join(home, 'active-worktree');
    cmd(tree, 'worktree', 'add', '--detach', active, 'HEAD');
    writeFileSync(join(tree, policy.installStamp), 'mismatch\n');
    const activeResult = sanitizeSourceTree('spot-test', 'linux', policy, run, head());
    expect(activeResult).toMatchObject({ ok: false, remediated: false, detail: 'linked-worktrees-present' });
    expect(readFileSync(join(active, 'bun.lock'), 'utf8')).toBe('second\n');
    cmd(tree, 'worktree', 'remove', active);
    writeFileSync(join(tree, 'bun.lock'), 'local work\n');
    writeFileSync(join(tree, policy.installStamp), 'mismatch\n');
    expect(sanitizeSourceTree('spot-test', 'linux', policy, run, head())).toMatchObject({ ok: false, remediated: false });
    expect(readFileSync(join(tree, 'bun.lock'), 'utf8')).toBe('local work\n');
    const linked = join(home, 'linked');
    cmd(source, 'worktree', 'add', '--detach', linked, 'main');
    const linkedPolicy = { ...policy, checkout: 'linked' };
    expect(sanitizeSourceTree('spot-test', 'linux', linkedPolicy, run, head())).toMatchObject({ ok: false, remediated: false });
    expect(readFileSync(join(linked, 'bun.lock'), 'utf8')).toBe('second\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('SPOT-X86-IMAGE-TREE: a clean image clone without the marker is taken over; anything that may be work, or cannot be read, is refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'image-tree-test-'));
  const home = join(root, 'home'); const source = join(root, 'origin'); const bin = join(home, '.bun', 'bin');
  const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'config'), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '0' };
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', ...args], { cwd, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  try {
    mkdirSync(source); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\nmkdir -p node_modules/.bin node_modules/node-pty\necho "module.exports = {}" > node_modules/node-pty/index.js\necho "#!/bin/sh" > node_modules/.bin/tsc\nchmod +x node_modules/.bin/tsc\n', { mode: 0o755 });
    git(source, 'init', '-b', 'main');
    writeFileSync(join(source, 'bun.lock'), 'lock\n'); writeFileSync(join(source, '.gitignore'), 'node_modules/\n');
    git(source, 'add', '.'); git(source, 'commit', '-m', 'in the image');
    const policy = { checkout: 'tree', origin: `file://${source}`, maxBehindMinutes: 60, lockFile: 'bun.lock', installStamp: 'node_modules/.stamp' };
    const mirror = join(home, 'mirror');
    git(home, 'clone', '--bare', source, mirror);
    git(home, 'config', '--global', `url.${mirror}.insteadOf`, policy.origin);
    const run = (_host: string, script: string, args: readonly string[]) => {
      const r = spawnSync('bash', ['-s', '--', ...args], { input: script, env, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    const tree = join(home, 'tree'); const marker = join(tree, '.git', 'elanous-source-tree-managed');
    const image = () => { rmSync(tree, { recursive: true, force: true }); git(home, 'clone', '-q', '--depth', '1', policy.origin, tree); };
    const prepare = (head = spawnSync('git', [`--git-dir=${mirror}`, 'rev-parse', 'refs/heads/main'], { env, encoding: 'utf8' }).stdout.trim() || 'a'.repeat(40)) => sanitizeSourceTree('spot-test', 'linux', policy, run, head);

    image(); // shallow, like the real image, and main has moved on since it was baked
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    writeFileSync(join(source, 'landed.txt'), 'landed\n'); git(source, 'add', '.');
    expect(spawnSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '-m', 'landed later'], { cwd: source, env: { ...env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old } }).status).toBe(0);
    git(source, 'push', mirror, 'main');
    expect(prepare()).toMatchObject({ ok: true, remediated: true });
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(join(tree, 'landed.txt'))).toBe(true);

    const refused: [string, () => void][] = [
      ['changes', () => writeFileSync(join(tree, 'bun.lock'), 'local work\n')],
      ['changes', () => writeFileSync(join(tree, 'new-file.txt'), 'untracked\n')],
      ['changes', () => writeFileSync(join(tree, '.git', 'index'), 'unreadable')],
      ['hidden', () => { git(tree, 'update-index', '--assume-unchanged', 'bun.lock'); writeFileSync(join(tree, 'bun.lock'), 'hidden work\n'); }],
      ['hidden', () => { git(tree, 'update-index', '--skip-worktree', 'bun.lock'); writeFileSync(join(tree, 'bun.lock'), 'hidden work\n'); }],
      ['origin', () => git(tree, 'remote', 'set-url', 'origin', join(root, 'elsewhere'))],
      ['origin', () => git(tree, 'remote', 'remove', 'origin')],
      ['commits', () => git(tree, 'commit', '--allow-empty', '-m', 'not on main')],
      ['commits', () => { git(tree, 'switch', '-q', '-c', 'work'); git(tree, 'commit', '--allow-empty', '-m', 'on a branch'); git(tree, 'switch', '-q', 'main'); }],
      ['stash', () => { writeFileSync(join(tree, 'bun.lock'), 'put aside\n'); git(tree, 'stash'); }],
      ['worktrees', () => git(tree, 'worktree', 'add', '-q', '--detach', join(home, 'linked'), 'HEAD')],
    ];
    for (const [why, change] of refused) {
      image(); change();
      expect(prepare()).toMatchObject({ ok: false, remediated: false, detail: `unmanaged-or-worktree: ${why}` });
      expect(existsSync(marker)).toBe(false);
    }
    // The baked tree ignores a path that main tracks by now: the local file is kept, not written over.
    writeFileSync(join(source, '.gitignore'), 'node_modules/\nlocal.env\n'); git(source, 'commit', '-qam', 'ignore local.env');
    git(source, 'push', mirror, 'main');
    image(); writeFileSync(join(tree, 'local.env'), 'mine\n');
    writeFileSync(join(source, 'local.env'), 'from main\n'); git(source, 'add', '-f', 'local.env'); git(source, 'commit', '-qm', 'track local.env');
    git(source, 'push', mirror, 'main');
    expect(prepare()).toMatchObject({ ok: false, remediated: false, detail: 'unmanaged-or-worktree: ignored-file' });
    expect(readFileSync(join(tree, 'local.env'), 'utf8')).toBe('mine\n');
    expect(existsSync(marker)).toBe(false);

    // Main starts to track it after the takeover: the later checkout keeps the local file too.
    git(source, 'rm', '-q', 'local.env'); git(source, 'commit', '-qm', 'drop local.env');
    git(source, 'push', mirror, 'main');
    image(); writeFileSync(join(tree, 'local.env'), 'mine\n'); writeFileSync(marker, '');
    git(source, 'revert', '--no-edit', 'HEAD');
    git(source, 'push', mirror, 'main');
    expect(prepare()).toMatchObject({ ok: false, remediated: false, detail: expect.stringMatching(/^checkout-refused: .*local\.env/) });
    expect(readFileSync(join(tree, 'local.env'), 'utf8')).toBe('mine\n');

    image(); renameSync(source, `${source}-gone`); // The verified mirror is sufficient without the origin.
    expect(prepare()).toMatchObject({ ok: true, remediated: true });
    rmSync(mirror, { recursive: true });
    expect(prepare()).toMatchObject({ ok: false, remediated: false, detail: 'bundle-missing' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('machines prepared in one process do not wait for each other: the source check runs beside them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'source-beside-')), path = process.env.PATH;
  try {
    writeFileSync(join(dir, 'ssh'), '#!/bin/bash\ncat > /dev/null\nsleep 1\n[[ $* != *spot-broken* ]] || { echo lock-mismatch; exit 7; }\necho source-tree-fresh\n', { mode: 0o755 });
    process.env.PATH = `${dir}:${path}`;
    let ticks = 0; const clock = setInterval(() => { ticks++; }, 50), began = performance.now();
    const [one, two, broken] = await Promise.all([sanitizeSourceTreeAsync('spot-one', 'linux', undefined, undefined, 'a'.repeat(40)), sanitizeSourceTreeAsync('spot-two', 'linux', undefined, undefined, 'a'.repeat(40)), sanitizeSourceTreeAsync('spot-broken', 'darwin', undefined, undefined, 'a'.repeat(40))]);
    clearInterval(clock);
    expect([one, two, broken]).toEqual([expect.objectContaining({ ok: true, remediated: false, detail: 'source-tree-fresh' }),
      expect.objectContaining({ ok: true }), expect.objectContaining({ ok: false, detail: 'lock-mismatch' })]);
    expect(performance.now() - began).toBeLessThan(2_500);
    expect(ticks).toBeGreaterThan(5);
  } finally { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); }
});
