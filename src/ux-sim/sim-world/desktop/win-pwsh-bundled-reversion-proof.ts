// Drive the real bundled-runtime doctor against a fixture desktop bundle.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import profiles from '../../../../graphs/policies/shell-profiles.yaml';
import { installPwshRuntime, pwshRuntimeDoctor } from '../../../platform/win-pwsh-runtime.js';
import { universe } from './win-bundled-pwsh7-runtime.js';
import type { SimWorldScenario } from '../types.js';

const policy = (profiles as { powershell_child: { bundled_env: string; bundled_skip: string } }).powershell_child;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PWSH-BUNDLED-REVERSION-PROOF',
  title: 'Two seeds distinguish main from assertion-red reverted product',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'desktop');
    const desktop = universe(join(home, 'resources'), ctx.seed);
    assert.equal(installPwshRuntime(desktop.deps('x64')).status, 'ok');
    // The leading slash makes this absolute under both the host and Windows path rules.
    const dir = `/${join(home, 'resources', desktop.lock.version)}`;
    const env = { NODE_ENV: 'test', LOCALAPPDATA: home, [policy.bundled_env]: dir, PROCESSOR_ARCHITECTURE: 'AMD64' };
    const root = join(home, 'user');
    const signatures = (files: string[]) => files.map(() => ({ status: 'Valid', subject: 'CN=Microsoft Corporation, O=Microsoft Corporation' }));
    const healthy = pwshRuntimeDoctor(env, { root, arch: 'x64', lock: desktop.lock, baseline: () => ({ ok: true }), signatures });
    assert.equal(healthy.status, 'ok', 'a valid bundled runtime must be accepted');
    assert.equal(healthy.dir, dir);
    const rejected = pwshRuntimeDoctor(env, { root, arch: 'x64', lock: desktop.lock, baseline: () => ({ ok: true }), signatures: () => null });
    assert.equal(rejected.status, 'signature-invalid', 'a missing signature answer must reject the bundle');
    assert.match(rejected.detail ?? '', /bundled skipped/);
    ctx.recorder.event('pwsh-bundle.checked', { healthy: healthy.status, rejected: rejected.status });
    return { ok: true };
  },
}];
