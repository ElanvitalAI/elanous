import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { liveRustRunner, type RustHost } from '../../../platform/win-rust.js';
import { windows } from './win-doctor-rust.js';
import type { OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

// Bare elangram Hyper-V VM: no cargo anywhere, an expandable user PATH, a clean disk.
// The real shipped CLI (`elanous doctor --add rust`) runs against the machine's own
// synthetic host while the VM layer injects the UAC decision and the installer result —
// no shadow renderer, no real install, no UAC auto-press (OP 12-16 stop list).
type Uac = 'approve' | 'decline';
type InstallResult = 'ok' | 'fail';

export function bareVm() {
  const home = 'C:\\Users\\student';
  const bin = home + '\\.cargo\\bin';
  const pc = windows('clean');
  // Bare VM flavor: the user PATH keeps raw expandable entries (kind preserved, #46923).
  pc.registry.raw = '%USERPROFILE%\\bin;C:\\old';
  const vmDisk = new Map<string, string>();
  const vmArtifacts: string[] = [];
  const vmApprovals: string[][] = [];
  const adminAccounts: string[] = [];
  let uac: Uac = 'approve';
  let installResult: InstallResult = 'ok';
  let linkerInstalled = false; // bare VM: no MSVC linker until the injected install lands
  const snapshot = () => ({
    regRaw: pc.registry.raw, regKind: pc.registry.kind, regWrites: pc.registry.writes,
    regBroadcasts: pc.registry.broadcasts, files: [...vmDisk.keys()], artifacts: vmArtifacts.length,
  });
  let snap = snapshot();
  const baseProbe = pc.rustHost.probe;
  const machinePath = () => pc.machine.path;
  const registryDoor = (script: string) => {
    if (script.includes('SendMessageTimeout') && script.includes('"Environment"')) { pc.registry.broadcasts++; return { code: 0, stdout: '' }; }
    return undefined;
  };
  const probe: OnboardingDeps = {
    ...baseProbe,
    run(cmd, args, env) {
      if (cmd.endsWith('vswhere.exe')) {
        // The linker probe answers from the injected installer result.
        assert.deepEqual(args.slice(0, 4), ['-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64']);
        return linkerInstalled ? { code: 0, stdout: 'C:\\VS' } : { code: 0, stdout: '' };
      }
      const door = /powershell|pwsh/i.test(cmd) ? registryDoor(args.at(-1) ?? '') : undefined;
      if (door) return door;
      return baseProbe.run(cmd, args, env);
    },
  };
  const admin = (lines: string[]) => {
    vmApprovals.push(lines);
    assert.equal(lines.length, 1, 'exactly one approval request — the single human UAC click');
    assert.ok(lines[0].startsWith('winget install Microsoft.VisualStudio.2022.BuildTools'), 'Build Tools arrive through winget');
    assert.ok(lines[0].includes('--add Microsoft.VisualStudio.Workload.VCTools --passive --wait'));
    assert.ok(!/rustup/i.test(lines[0]), 'the elevated door never installs the toolchain');
    assert.ok(!/RunAs|SendKeys|AutoUac/i.test(lines[0]), 'no auto-press, no UAC suppression');
    if (uac === 'decline') return { approved: false, codes: [1], restartNeeded: false };
    adminAccounts.push('BuildTools:admin');
    linkerInstalled = installResult === 'ok';
    return { approved: true, codes: [installResult === 'ok' ? 0 : 1], restartNeeded: false };
  };
  const run = (line: string) => {
    const r = pc.rustHost.run(line); // the machine's own script handler (asserts + registry write)
    const ids = [...line.matchAll(/ELN_RUST_STAGE=([a-z0-9-]+)/g)].map(m => m[1]);
    for (const id of ids) vmArtifacts.push('stage:' + id);
    if (ids.includes('toolchain')) { vmDisk.set(bin + '\\rustc.exe', 'ELN toolchain'); vmDisk.set(bin + '\\cargo.exe', 'ELN toolchain'); }
    return r;
  };
  const rustHost: RustHost = { probe, run, admin };
  const cargoHello = () => {
    if (!vmDisk.has(bin + '\\cargo.exe')) return { refused: true as const };
    vmDisk.set(home + '\\src\\hello.rs', 'fn main() { println!("Hello, world!"); }');
    vmDisk.set(home + '\\target\\hello.exe', 'Hello, world!\n');
    return { refused: false as const, status: 0, stdout: 'Hello, world!\n' };
  };
  return {
    pc, probe, rustHost, cargoHello, machinePath,
    vm: {
      disk: vmDisk, approvals: vmApprovals, adminAccounts, artifacts: vmArtifacts, registry: pc.registry,
      snapshot, snap: () => snap, mark: () => { snap = snapshot(); },
      configure(o: { uac?: Uac; installResult?: InstallResult } = {}) {
        if (o.uac) uac = o.uac;
        if (o.installResult) installResult = o.installResult;
      },
      rollback() {
        Object.assign(pc.registry, { raw: snap.regRaw, kind: snap.regKind, writes: snap.regWrites, broadcasts: snap.regBroadcasts });
        vmArtifacts.length = 0;
        vmDisk.clear();
        return snapshot();
      },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-RUST-BUILDTOOLS-VM-PROOF',
  title: 'Bare VM snapshot: doctor --add rust installs VS Build Tools + Rust with one human UAC click, cargo hello builds, rollback restores clean',
  async run(ctx) {
    const invoke = async (vm: ReturnType<typeof bareVm>, lines: string[]) => {
      let exit = 0;
      const program = new Command().exitOverride();
      const run = liveRustRunner({ ...vm.probe.env, PSModulePath: 'pwsh7' }, vm.probe.exists,
        (_, args, options) => {
          assert.equal(options.env.PSModulePath, undefined);
          const result = vm.rustHost.run(args.at(-1)!);
          return { status: result.code, stdout: result.output, stderr: result.stderr ?? '' };
        });
      registerDoctorCommand(program, {
        onboardingDeps: vm.probe, onboardingFixRunner: run, onboardingAdminRunner: vm.rustHost.admin,
        out: { log: line => lines.push(line) }, setExitCode: code => { exit = code; },
      });
      await program.parseAsync(['doctor', '--add', 'rust'], { from: 'user' });
      return exit;
    };

    // C1: snapshot → install (one human UAC click) → rustc/cargo verify → cargo build hello → rollback clean.
    const vm = bareVm();
    assert.ok(!vm.probe.exists('C:\\Users\\student\\.cargo\\bin\\rustup.exe'), 'bare VM has no rustup');
    vm.vm.mark(); // snapshot taken before anything runs
    const before = vm.machinePath();
    const out: string[] = [];
    const exit = await invoke(vm, out);
    assert.equal(exit, 0);
    assert.deepEqual(out.filter(line => line.startsWith('id=')), [
      'id=build-tools code=0 reason=ok stderr=-', 'id=download code=0 reason=ok stderr=-',
      'id=sha256 code=0 reason=ok stderr=-', 'id=rustup-init code=0 reason=ok stderr=-',
      'id=toolchain code=0 reason=ok stderr=-', 'id=path code=0 reason=ok stderr=-',
      'id=verify code=0 reason=ok stderr=-',
    ]);
    assert.deepEqual(out.filter(line => !line.startsWith('id=')), [
      'About 2–3 GB · 10–30 minutes · one administrator approval',
      '[1/3] Installing VS Build Tools C++', '[2/3] Preparing rustup and the Rust toolchain',
      '[3/3] Checking rustc -V, cargo and linker', 'Rust stable 9.0.0 · cargo ok · linker ok',
    ]);
    assert.equal(vm.vm.approvals.length, 1, 'one approval — the person clicks UAC once in the VM console');
    assert.equal(vm.machinePath(), before, 'machine PATH must not change');
    // #46923: the shipped CLI keeps the raw expandable entries and their registry kind.
    assert.equal(vm.vm.registry.kind, 'ExpandString');
    assert.equal(vm.vm.registry.raw, 'C:\\Users\\student\\.cargo\\bin;%USERPROFILE%\\bin;C:\\old');
    const hello = vm.cargoHello();
    assert.ok(!hello.refused, 'cargo present after install');
    assert.equal(hello.stdout, 'Hello, world!\n');
    assert.ok(vm.vm.disk.has('C:\\Users\\student\\src\\hello.rs') && vm.vm.disk.has('C:\\Users\\student\\target\\hello.exe'));
    const after = vm.vm.rollback();
    assert.equal(vm.vm.registry.raw, '%USERPROFILE%\\bin;C:\\old');
    assert.equal(vm.vm.registry.kind, 'ExpandString');
    assert.equal(vm.vm.registry.writes, vm.vm.snap().regWrites, 'registry writes restored to the snapshot value');
    assert.deepEqual(after.files, [], 'VM disk clean after rollback');
    assert.equal(after.artifacts, 0, 'install artifacts rolled back');
    assert.ok(vm.cargoHello().refused, 'cargo is gone after rollback');
    ctx.recorder.event('win-rust.vm.proof', {
      phase: 'install', cli: 'elanous doctor --add rust', injected: ['uac approve', 'install ok'],
      uacClicks: 1, greenSteps: 7, cargo: 'hello ok', rollback: 'clean',
    });

    // E1 — UAC declined: needs_uac reason, the elevated step holds, the user-level steps continue.
    const declined = bareVm();
    declined.vm.configure({ uac: 'decline' });
    const dOut: string[] = [];
    assert.equal(await invoke(declined, dOut), 1);
    assert.match(dOut.at(-1)!, /id=build-tools code=1 reason=approval_failed/);
    assert.ok(declined.pc.accounts.includes('rustup:user'), 'user-level rustup continued');
    assert.deepEqual(declined.vm.adminAccounts, [], 'the elevated install never proceeded');
    assert.equal(declined.vm.approvals.length, 1);
    assert.ok(typeof declined.vm.registry.raw === 'string', 'user PATH registry value exists');
    assert.match(declined.vm.registry.raw, /^C:\\Users\\student\\.cargo\\bin;/, 'user PATH entry landed at user level');
    assert.equal(declined.machinePath(), 'C:\\Windows\\system32;C:\\MachineTools', 'machine PATH untouched');
    ctx.recorder.event('win-rust.vm.edge', { edge: 'uac-declined', reason: 'approval_failed', userLevel: 'continued' });

    // E1 — installer failure: disclosed reason; rollback leaves the VM clean.
    const failed = bareVm();
    failed.vm.configure({ installResult: 'fail' });
    const fOut: string[] = [];
    assert.equal(await invoke(failed, fOut), 1);
    assert.match(fOut.at(-1)!, /id=build-tools code=1 reason=install_failed/);
    assert.ok(failed.vm.disk.has('C:\\Users\\student\\.cargo\\bin\\cargo.exe'), 'the rustup half had already landed');
    const fAfter = failed.vm.rollback();
    assert.deepEqual(fAfter.files, [], 'failed install rolls back clean too');
    assert.ok(failed.cargoHello().refused);
    ctx.recorder.event('win-rust.vm.edge', { edge: 'install-failed', reason: 'install_failed', rollback: 'clean' });

    // E1 — interrupted mid-run, then resumed on the same VM: rustup stays, nothing re-downloads.
    const interrupted = bareVm();
    interrupted.vm.configure({ installResult: 'fail' });
    const iOut: string[] = [];
    assert.equal(await invoke(interrupted, iOut), 1);
    assert.match(iOut.at(-1)!, /id=build-tools code=1 reason=install_failed/);
    const artifactsBefore = interrupted.vm.artifacts.length;
    const approvalsBefore = interrupted.vm.approvals.length;
    interrupted.vm.configure({ installResult: 'ok' });
    const rOut: string[] = [];
    assert.equal(await invoke(interrupted, rOut), 0);
    assert.deepEqual(interrupted.vm.artifacts.slice(artifactsBefore), [],
      'resume re-runs only the failed Build Tools step and the check — no second download, rustup-init, or PATH stage');
    assert.deepEqual(rOut.filter(l => l.startsWith('id=')), [
      'id=build-tools code=0 reason=ok stderr=-', 'id=verify code=0 reason=ok stderr=-',
    ]);
    assert.ok(rOut.some(l => /Rust stable 9\.0\.0 · cargo ok · linker ok/.test(l)), 'resumed install ends green');
    assert.equal(interrupted.vm.approvals.length, approvalsBefore + 1,
      'finishing the resume still costs exactly one more human UAC click');
    ctx.recorder.event('win-rust.vm.edge', { edge: 'resume', reRunSteps: ['build-tools', 'verify'], skipped: ['download', 'sha256', 'rustup-init', 'toolchain', 'path'] });
    return { ok: true };
  },
}];
