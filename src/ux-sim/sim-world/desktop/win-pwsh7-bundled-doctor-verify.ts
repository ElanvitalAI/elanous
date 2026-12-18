// Real doctor and repair runner. Only the ZIP transport, 5.1 answers and unrelated OS probes are fixtures.
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import profiles from '../../../../graphs/policies/shell-profiles.yaml';
import { applyOnboardingFixes, buildOnboardingReport, liveOnboardingFixRunner } from '../../../cli/doctor-onboarding.js';
import { installPwshRuntime, livePwshRuntimeDoctor, pwshRuntimeArch, pwshSignatureScript } from '../../../platform/win-pwsh-runtime.js';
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
      const dir = join(home, 'resources', lock.version);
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
              status: invalid && name === lock.coreFiles.at(-1) ? 'Invalid' : 'Valid', subject: lock.signer,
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
      if (fault === 'tampered') writeFileSync(join(dir, lock.coreFiles.at(-1)!), 'modified');
      invalid = fault === 'signature-invalid';
      const before = report();
      const runtime = before.env.find(r => r.id === 'pwsh-runtime')!;
      if (runtime?.pwshRuntime?.status !== fault) {
        return simWorldFailure(`expected ${fault}, got ${runtime?.pwshRuntime?.status ?? 'no runtime row'}`);
      }
      assert.equal(runtime.status, 'fixable');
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
}];
