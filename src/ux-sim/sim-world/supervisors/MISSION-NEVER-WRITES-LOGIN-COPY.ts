import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installRemoteCodexCliMirror, installRemoteProviderAccessMirrors, type SshRunner } from '../../../task-agent/parent-host.js';
import { issueCodexLease, revokeCodexLease, type CodexLeaseDeps } from '../../../secret/codex-lease.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const relative = '.elanous/remote-parent-credentials/cli-mirror';
const now = 1_800_000_000_000;
const mirror = { account: 'default', elanousAuth: JSON.stringify({ version: 1, providers: { 'openai-codex': { tokens: { accessToken: 'fake', refreshToken: '', refresh_token: '' } } } }), codexAuth: JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'fake', refreshToken: '', refresh_token: '' } }) };

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'login-copy');
  const owner = join(root, 'owner.json');
  mkdirSync(root, { recursive: true });
  writeFileSync(owner, JSON.stringify({ version: 1, providers: { 'openai-codex': { tokens: { accessToken: 'fake', refreshToken: 'fake-refresh', expiresAt: now + 8 * 3600000 } } } }));
  const old = process.env.ELANOUS_MISSION_CONTEXT;
  process.env.ELANOUS_MISSION_CONTEXT = JSON.stringify({ missionId: 'fake', storeRoot: root });
  try {
    const failures: string[] = [];
    for (const door of ['codex', 'provider', 'lease']) {
      for (const kind of ['host', 'alias', 'private', 'normal', 'lookup-error', 'lookup-empty', 'lookup-broken', 'lookup-unknown']) {
        const accountHome = join(root, door, kind, 'account'), privateHome = join(root, door, kind, 'private');
        const protectedHome = kind === 'host' || kind === 'alias' || kind.startsWith('lookup-');
        process.env.ELANOUS_MISSION_CONTEXT = kind === 'normal' ? '' : JSON.stringify({ missionId: 'fake', storeRoot: root });
        mkdirSync(accountHome, { recursive: true });
        const alias = join(root, door, kind, 'alias');
        if (kind === 'alias') symlinkSync(accountHome, alias);
        const home = kind === 'alias' ? alias : kind === 'private' ? privateHome : accountHome;
        const dir = join(home, relative), file = join(dir, 'auth.json');
        mkdirSync(dir, { recursive: true });
        const original = JSON.stringify({ version: 1, providers: { marker: { source: 'original' } } });
        writeFileSync(file, original);
        const ssh: SshRunner = (_host, script, _timeout, stdin) => {
          // Replace only the OS account database boundary. The real generated script still runs.
          const lookup = kind === 'lookup-error' ? '(()=>{throw new Error("unavailable")})' : kind === 'lookup-empty' ? '(()=>"")' : kind === 'lookup-broken' ? '(()=>"broken:line")' : kind === 'lookup-unknown' ? '(()=>"unknown")' : '(()=>process.platform==="darwin"?"NFSHomeDirectory: "+process.env.SIM_ACCOUNT_HOME:"u:x:"+process.getuid()+":1::"+process.env.SIM_ACCOUNT_HOME+":/bin/sh")';
          const patched = script.replaceAll('require("node:child_process").execFileSync', lookup);
          const result = spawnSync('/bin/sh', ['-c', patched], { input: stdin, encoding: 'utf8', env: { ...process.env, HOME: home, SIM_ACCOUNT_HOME: accountHome } });
          return { status: result.status, stdout: result.stdout, stderr: result.stderr };
        };
        let failed = false;
        try {
          if (door === 'codex') installRemoteCodexCliMirror({ host: 'fixture', cwd: root }, [mirror], ssh);
          else if (door === 'provider') installRemoteProviderAccessMirrors({ host: 'fixture', cwd: root }, [{ provider: 'grok', access: 'fake', expiresAt: Date.now() + 3600000 }], ssh);
          else {
            const deps: CodexLeaseDeps = { now: () => now, ownerHost: () => 'owner', isOwnerHost: () => true, ownerStorePath: () => owner, stateRoot: () => join(root, 'state-' + String(protectedHome)), allowedRoots: () => [], allowedHosts: () => ['fixture'], spotHost: () => false, refreshOwnerAccount: async () => {}, ssh, newLeaseId: () => 'fake-lease' };
            const lease = await issueCodexLease({ to: 'fixture' }, deps);
            if ((statSync(file).mode & 0o777) !== 0o400) failures.push(`${door}/${kind}: install mode is not 0400`);
            revokeCodexLease({ leaseId: lease.leaseId }, deps);
            if ((statSync(file).mode & 0o777) !== 0o400) failures.push(`${door}/${kind}: revoke mode is not 0400`);
          }
        } catch { failed = true; }
        const unchanged = readFileSync(file, 'utf8') === original;
        if (protectedHome ? !failed || !unchanged : failed || unchanged) failures.push(`${door}/${kind}: failed=${failed}, unchanged=${unchanged}`);
        if (!protectedHome && (statSync(file).mode & 0o777) !== 0o400) failures.push(`${door}/${kind}: final mode is not 0400`);
      }
    }
    // Issue outside a mission, then renew inside one against the same account home and ledger.
    const home = join(root, 'renew-home');
    mkdirSync(home, { recursive: true });
    const ssh: SshRunner = (_host, script, timeout, stdin) => {
      const lookup = '(()=>process.platform==="darwin"?"NFSHomeDirectory: "+process.env.SIM_ACCOUNT_HOME:"u:x:"+process.getuid()+":1::"+process.env.SIM_ACCOUNT_HOME+":/bin/sh")';
      const result = spawnSync('/bin/sh', ['-c', script.replaceAll('require("node:child_process").execFileSync', lookup)], { input: stdin, encoding: 'utf8', timeout, env: { ...process.env, HOME: home, SIM_ACCOUNT_HOME: home } });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    };
    const deps: CodexLeaseDeps = { now: () => now, ownerHost: () => 'owner', isOwnerHost: () => true, ownerStorePath: () => owner, stateRoot: () => join(root, 'renew-state'), allowedRoots: () => [], allowedHosts: () => ['fixture'], spotHost: () => false, refreshOwnerAccount: async () => {}, ssh, newLeaseId: () => 'renew-lease' };
    process.env.ELANOUS_MISSION_CONTEXT = '';
    await issueCodexLease({ to: 'fixture' }, deps);
    process.env.ELANOUS_MISSION_CONTEXT = JSON.stringify({ missionId: 'fake', storeRoot: root });
    let refusal = '';
    try { await issueCodexLease({ to: 'fixture', renew: true }, deps); } catch (error) { refusal = error instanceof Error ? error.message : String(error); }
    if (!refusal.includes('private HOME')) failures.push(`lease/renew: missing private HOME remedy: ${refusal}`);
    if (failures.length) return { ok: false, reason: 'login-copy mismatch', diff: failures.join('; ') };
    ctx.recorder.event('mission-login-copy', { doors: 3, protected: true, privateHome: true });
    return { ok: true };
  } finally { if (old === undefined) delete process.env.ELANOUS_MISSION_CONTEXT; else process.env.ELANOUS_MISSION_CONTEXT = old; }
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'MISSION-NEVER-WRITES-LOGIN-COPY', title: 'Mission cannot replace host login copies', run }];
