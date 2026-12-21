import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installRemoteGrokAccess, installRemoteProviderAccessMirrors } from '../../../task-agent/parent-host.js';
import { loadGrokCliPolicy } from '../../../grok/cli-policy.js';
import { refreshGrokSubscriptionToken } from '../../../grok/credential.js';
import { loadReadinessPolicy, parseProbe } from '../../../kit/host-readiness/index.js';
import { sweepHostSync } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { loadSubscriptionSignInPolicy, runSubscriptionSignIn } from '../../../onboarding/subscription-sign-in.js';

// supervisors/GOAL-GROK-AUTH-MIRROR-KEY-PROOF: synthetic events at mirror → host sweep → onboarding.
// No network or real credentials. The fake vendor independently implements the public auth key contract.
const canonical = 'https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828';
const legacy = 'https://auth.x.ai::hq-mirror';
const access = 'synthetic-access-only';

test('canonical mirror → signed-in call; old key → precise failure; both writers and sweep use the real entry points', () => {
  const home = mkdtempSync(join(tmpdir(), 'grok-mirror-proof-'));
  try {
    const bin = join(home, 'bin'); mkdirSync(bin);
    writeFileSync(join(bin, 'grok'), `#!/usr/bin/env node
const fs=require('node:fs'), home=process.env.HOME;
if(process.argv[2]==='--version') { console.log('grok 1.0.112'); process.exit(0); }
fs.appendFileSync(home+'/calls', JSON.stringify(process.argv.slice(2))+'\\n');
if(process.env.XAI_API_KEY || process.env.GROK_API_KEY || process.env.GROK_CODE_XAI_API_KEY) process.exit(7);
const auth=JSON.parse(fs.readFileSync(home+'/.grok/auth.json','utf8'));
if(!auth[${JSON.stringify(canonical)}]?.key) { console.error('Not signed in'); process.exit(1); }
if(fs.existsSync(home+'/reject')) { console.error('Not signed in ${access}'); process.exit(0); }
console.log('OK');
`, { mode: 0o700 });
    // Prevent all optional tool probes from reaching any installed fleet CLI.
    for (const name of ['eln', 'elanous', 'codex', 'gh', 'tailscale', 'docker', 'sudo'])
      writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, XAI_API_KEY: 'synthetic-api-key' };
    const shell = (_host: string, script: string, _timeout: number, stdin?: string) => {
      expect(script).not.toContain(access);
      const r = spawnSync('/bin/sh', ['-c', script], { env, input: stdin, encoding: 'utf8', timeout: 15000 });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    const target = { host: 'synthetic-worker', cwd: home };
    const policy = loadReadinessPolicy();
    const fact: HostFact = { host: target.host, state: 'active', roles: ['hand'], tags: ['brain:grok'],
      paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 0, ncpu: 1, note: null, source: 'ledger' };
    const probe = () => {
      let measured = '';
      sweepHostSync({ policy: { ...policy, sweep: { ...policy.sweep, pathPrefix: bin } }, done: null, now: () => new Date() }, fact,
        (host, script, timeout) => { const r = shell(host, script, timeout); measured = r.stdout; return { ...r, startMs: 0, endMs: 1 }; });
      expect(measured).not.toContain(access);
      return parseProbe(measured);
    };
    const expiresAt = Date.now() + 3_600_000;
    for (const install of [
      () => installRemoteGrokAccess(target, { key: access, expiresAt: new Date(expiresAt).toISOString() }, shell),
      () => installRemoteProviderAccessMirrors(target, [{ provider: 'grok', access, expiresAt }], shell),
    ]) {
      install();
      expect(probe().brain_login).toBe('ok');
      expect(JSON.parse(readFileSync(join(home, '.grok/auth.json'), 'utf8'))[canonical].key).toBe(access);
      expect(probe().brain_auth).toBe('ok');
      expect(refreshGrokSubscriptionToken({ home, execImpl: () => { throw Error('mirror must not refresh'); } })).toBe('no-credential');
    }
    expect(readFileSync(join(home, 'calls'), 'utf8')).toContain('--single');
    writeFileSync(join(home, 'reject'), '');
    expect(probe().brain_login).toBe('grok-not-signed-in'); // zero exit cannot disguise an auth failure
    rmSync(join(home, 'reject'));
    writeFileSync(join(home, '.grok/auth.json'), JSON.stringify({ [legacy]: { key: access } }));
    expect(probe().brain_login).toBe('grok-auth-key-mismatch');
    writeFileSync(join(bin, 'grok'), '#!/bin/sh\necho "grok 1.0.41"\n', { mode: 0o700 });
    expect(probe().brain_login).toBe('grok-upgrade-required');
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 60000);

test('old CLI enters the onboarding installer and must meet the floor before verification', async () => {
  const policy = loadSubscriptionSignInPolicy(); policy.order = ['grok'];
  const steps: string[] = []; let version = 'grok 1.0.41';
  const result = await runSubscriptionSignIn({ vendor: 'grok', codexModel: '', refs: { claude: '', agy: '' } }, {
    policy, wsl: false, env: {}, binary: () => '/synthetic/grok', grokSignedIn: () => true,
    capture: async () => ({ status: 0, stdout: version }), print: () => {}, confirm: async () => true,
    attached: async (cmd, args) => { steps.push('upgrade'); expect(cmd).toBe('bash'); expect(args).toEqual(['-c', policy.grok.install]); version = `grok ${loadGrokCliPolicy().minimumVersion}`; return 0; },
    verify: async () => { steps.push('verify'); return { ok: true }; }, save: () => { steps.push('save'); },
  });
  expect(result.ok).toBe(true);
  expect(steps).toEqual(['upgrade', 'verify', 'save']);
});
