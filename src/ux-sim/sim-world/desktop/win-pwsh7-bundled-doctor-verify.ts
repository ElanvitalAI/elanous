// Real doctor and repair runner. Only the ZIP transport, 5.1 answers and unrelated OS probes are fixtures.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import profiles from '../../../../graphs/policies/shell-profiles.yaml';
import { applyOnboardingFixes, buildOnboardingReport, liveOnboardingFixRunner } from '../../../cli/doctor-onboarding.js';
import { refuseBundledPowerShell, resolvePowerShell } from '../../../platform/win-powershell-child.cjs';
import { installPwshRuntime, livePwshRuntimeDoctor, pwshRuntimeArch, pwshRuntimeDoctor, pwshRuntimeLock, PWSH_RUNTIME_MARKER, pwshSignatureScript } from '../../../platform/win-pwsh-runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { universe } from './win-bundled-pwsh7-runtime.js';

const policy = (profiles as { powershell_child: { bundled_env: string; bundled_skip: string } }).powershell_child;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PWSH7-BUNDLED-DOCTOR-VERIFY',
  title: 'Desktop PowerShell verification and native user-scope repair',
  async run(ctx) {
    for (const fault of ['tampered', 'signature-invalid', 'version-mismatch'] as const) {
      const home = join(ctx.universeRoot, fault);
      const desktop = universe(join(home, 'resources'), ctx.seed);
      const built = installPwshRuntime(desktop.deps('x64'));
      assert.equal(built.status, 'ok');
      const { lock } = desktop;
      // The leading double slash is absolute for both win32.isAbsolute and the host filesystem.
      const dir = `/${join(home, 'resources', lock.version)}`;
      const root = join(home, 'user');
      const user = universe(root, ctx.seed);
      const env = { NODE_ENV: 'test' as const, LOCALAPPDATA: home, [policy.bundled_env]: dir,
        PROCESSOR_ARCHITECTURE: 'AMD64', PROCESSOR_ARCHITEW6432: fault === 'version-mismatch' ? 'ARM64' : '' };
      const arch = pwshRuntimeArch(env);
      assert.equal(arch, fault === 'version-mismatch' ? 'arm64' : 'x64');
      const flag = join(root, policy.bundled_skip);
      let invalid = false;
      let checks = 0;
      const report = () => buildOnboardingReport({ platform: 'win32', env, home, exists: () => false, run: () => null,
        pwshRuntime: () => livePwshRuntimeDoctor(env, (_file, args) => {
          const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le');
          if (script === pwshSignatureScript(lock.coreFiles.map(name => join(dir, name)))) {
            checks++;
            return { status: 0, stdout: JSON.stringify(lock.coreFiles.map(name => ({
              status: invalid && name === lock.coreFiles.at(-1) ? 'Invalid' : 'Valid', subject: 'CN=Microsoft Corporation, O=Microsoft Corporation',
            }))) };
          }
          return { status: 0, stdout: `${lock.baseline.powershell}|${lock.baseline.dotnetRelease}` };
        }, { root, lock, exists: () => true }) });
      const row = () => report().env.find(r => r.id === 'pwsh-runtime')!;
      if (arch === 'x64') {
        const healthy = row();
        assert.equal(healthy.status, 'ok');
        assert.equal(healthy.fix, undefined);
        assert.equal(healthy.pwshRuntime?.dir, dir);
        assert.equal(checks, 1);
        assert.equal(existsSync(flag), false);
      }
      if (fault === 'tampered') {
        const file = join(dir, lock.coreFiles.at(-1)!);
        const bytes = readFileSync(file);
        bytes[0] ^= 1;
        writeFileSync(file, bytes);
      }
      invalid = fault === 'signature-invalid';
      const before = report();
      const runtime = before.env.find(r => r.id === 'pwsh-runtime')!;
      if (runtime?.pwshRuntime?.status !== fault) {
        return simWorldFailure(`expected ${fault}, got ${runtime?.pwshRuntime?.status ?? 'no runtime row'}`);
      }
      assert.equal(runtime.status, 'fixable');
      assert.match(runtime.value, /bundled skipped/);
      assert.equal(runtime.fix, 'eln doctor --onboarding --fix --yes');
      assert.ok(existsSync(flag));
      const fix = liveOnboardingFixRunner('win32', env, () => { throw Error('unexpected shell'); }, () => user.deps(arch));
      const result = applyOnboardingFixes({ ...before, env: [runtime], tools: [] }, fix);
      assert.deepEqual(result.ran.map(r => r.code), [0]);
      assert.deepEqual(user.calls.download, [lock.arch[arch].url]);
      assert.deepEqual(user.calls.signatures, [lock.coreFiles]);
      const after = row();
      assert.equal(after.status, 'ok');
      assert.equal(after.pwshRuntime?.dir, join(root, lock.version));
      assert.match(after.value, /bundled skipped/);
      assert.ok(existsSync(flag));
      ctx.recorder.event('pwsh-bundle.repaired', { fault, arch, status: after.status });
    }
    return { ok: true };
  },
}, {
  id: 'WIN-PWSH7-BUNDLED-UNRECORDED-REJECTION',
  title: 'A desktop PowerShell whose rejection cannot be written down is not used',
  async run(ctx) {
    const lock = pwshRuntimeLock();
    // The resolver joins Windows paths. Answer it from the folders the real doctor worked on.
    const app = 'C:\\Program Files\\Elanous\\pwsh', home = 'C:\\Users\\kim\\AppData\\Local';
    const user = win32.join(home, 'Elanous', 'runtime', lock.dir);
    const marker = JSON.stringify({ schema: 1, version: lock.version, arch: 'x64', zipSha256: lock.arch.x64.sha256 });
    const bundled = win32.join(app, 'pwsh.exe'), flag = win32.join(user, policy.bundled_skip);
    const env = { LOCALAPPDATA: home, [policy.bundled_env]: app, PROCESSOR_ARCHITECTURE: 'AMD64', SystemRoot: 'C:\\Windows' };
    const pick = (o: { env?: Record<string, string>; flag?: () => boolean; stat?: string; canRecord?: boolean } = {}) =>
      resolvePowerShell(o.env ?? env, { probe: () => null, discovered: bundled, canRecord: () => o.canRecord ?? true, fs: {
        existsSync: file => file === bundled || (file === flag && !!o.flag?.()),
        readFileSync: file => { if (file !== win32.join(app, PWSH_RUNTIME_MARKER)) throw new Error('ENOENT'); return marker; },
        statSync: () => { throw Object.assign(new Error('no'), { code: o.stat ?? 'ENOENT' }); },
      } }).file === bundled;
    const wrong: string[] = [];
    const see = (name: string, used: boolean, want: boolean) => { ctx.recorder.event('pwsh-bundle.used', { name, used }); if (used !== want) wrong.push(`${name}: used=${used}`); };

    refuseBundledPowerShell(app, false); // each run is a new process: no earlier answer from the doctor
    see('healthy', pick(), true);
    see('user folder not writable', pick({ canRecord: false }), false);
    see('flag not readable', pick({ stat: 'EACCES' }), false);
    const { LOCALAPPDATA: _none, ...homeless } = env;
    see('no LOCALAPPDATA', pick({ env: homeless }), false);

    // The real doctor on a changed bundle, with a file where the user runtime folder should be: the flag cannot be written.
    const blocked = join(ctx.universeRoot, 'blocked');
    writeFileSync(blocked, 'a file, not a folder');
    const seen = pwshRuntimeDoctor(env, { root: join(blocked, 'pwsh'), arch: 'x64', lock, baseline: () => ({ ok: true }) });
    see('rejected, flag not written', pick(), false);
    if (seen.status !== 'needs-app-folder') wrong.push(`doctor said ${seen.status}`);
    assert.equal(readFileSync(blocked, 'utf8'), 'a file, not a folder');

    return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
  },
}];
