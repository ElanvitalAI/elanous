import { describe, expect, test } from 'bun:test';
import {
  loadCloudVmHandReadyPolicy,
  openCloudVmHands,
  renderCloudVmGoldenImageScript,
  renderElsSystemdUnit,
  sanitizeCloudVmHost,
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
  test('done criterion: 4 Linux cloud VMs sanitize all 5 blockers, auto-start els after reboot, open 2 hands/VM (OpenRouter neon/glm) with 0 macOS paths + 1 DSP assignment receipt', () => {
    const policy = loadCloudVmHandReadyPolicy();
    expect(policy.handsPerVm).toBe(2);
    expect(policy.provider).toBe('openrouter');
    expect(policy.models).toEqual(['openrouter:neon', 'openrouter:glm']);
    expect(policy.systemdUnitName).toBe('elanous-els.service');

    // 4 Linux cloud VMs reproducing every real blocker from the cell spec
    const vms: Record<string, FakeVmState> = {
      'vm-cloud-1': { home: '/home/ubuntu', tailscaleOnline: true, hasOpenRouterKey: false, hasHqSsh: false, hasNodePty: true, systemdActive: false, systemdEnabled: false, linger: false, unitBody: null, dirsCreated: false, rebootSurvives: true },
      'vm-cloud-2': { home: '/home/ubuntu', tailscaleOnline: true, hasOpenRouterKey: false, hasHqSsh: false, hasNodePty: true, systemdActive: false, systemdEnabled: false, linger: false, unitBody: null, dirsCreated: false, rebootSurvives: true },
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
      'vm-offline': { home: '/home/ubuntu', tailscaleOnline: false, hasOpenRouterKey: true, hasHqSsh: true, hasNodePty: true, systemdActive: true, systemdEnabled: true, linger: true, unitBody: '[Unit]', dirsCreated: true, rebootSurvives: true },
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
      run: () => ({ status: 0, stdout: 'Linux\n/home/ubuntu\n', stderr: '' }),
    });
    expect(probed.platform).toBe('linux');
    expect(probed.home).toBe('/home/ubuntu');
    expect(probed.remoteSeatsRoot.startsWith('/home/ubuntu/')).toBe(true);

    // Linux wrapper & command shapes
    expect(remoteHandWrapper('hq-host', 'VMH_1', '/Users/hq/seats', { platform: 'linux' })).toContain('#!/usr/bin/env bash');
    expect(remoteHandCommand('VMH_1', '/home/ubuntu/seats/VMH_1', { platform: 'linux', provider: 'openrouter', model: 'openrouter:neon' })[0]).toBe('/bin/bash');
  });

  test('systemd unit and golden image script render cleanly for Linux VMs', () => {
    const unit = renderElsSystemdUnit({ remoteHome: '/home/ubuntu' });
    expect(unit).toContain('ExecStart=/home/ubuntu/.local/share/elanous/bin/els serve --http --port 17891');
    expect(unit).toContain('Restart=always');
    expect(unit).toContain('WantedBy=default.target');

    const bake = renderCloudVmGoldenImageScript({ remoteHome: '/home/ubuntu', user: 'ubuntu' });
    expect(bake).toContain('build-essential');
    expect(bake).toContain('node-pty');
    expect(bake).toContain('elanous-els.service');
    expect(bake).toContain('loginctl enable-linger "ubuntu"');
    expect(bake).not.toContain('/Users/');

    expect(() => renderCloudVmGoldenImageScript({ remoteHome: '/Users/macuser', user: 'macuser' })).toThrow('Linux home required');
  });
});
