// SECURITY-FU-49550 review: the check score was a path hit on src/secret/codex-cli-mirror.ts,
// not a reported exploit. PR #49550 added padMirrorProbe (inspectMirror with accessOnly=true),
// which rejects entries where source !== 'mirror' or lease !== undefined, rejects refresh tokens
// and expired tokens, and never prints store entries or tokens. Pre-existing brainLoginProbe
// (accessOnly=false) keeps its leased+mirror behavior. Close without a product fix.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { brainLoginProbe, CODEX_LEASE_REMOTE_DIR, padMirrorProbe } from '../../../secret/codex-cli-mirror.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-49550-PROOF',
  title: 'Review padMirrorProbe access-only enforcement without exposing credentials',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'security-fu-49550-home');
    const dir = join(home, CODEX_LEASE_REMOTE_DIR);
    const codexHome = join(dir, 'codex-default');
    const bin = join(home, 'bin');
    const access = 'synthetic-access-token-49550';
    const refresh = 'synthetic-refresh-token-49550';
    try {
      mkdirSync(codexHome, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'codex'), '#!/bin/sh\ntest -f "$CODEX_HOME/auth.json"\n', { mode: 0o755 });
      writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: access } }));

      const now = Date.now();
      const expiresAt = now + 3_600_000;
      const runProbe = (cmd: string, entry: Record<string, unknown>) => {
        writeFileSync(join(dir, 'auth.json'), JSON.stringify({ providers: { 'openai-codex': entry } }));
        const r = spawnSync('sh', ['-c', cmd], {
          encoding: 'utf8',
          env: { ...process.env, HOME: home, PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ''}`, ELANOUS_CODEX_ACCOUNT: '' },
        });
        if (r.status !== 0) throw new Error(`probe failed: ${r.status}`);
        return r.stdout;
      };

      const accessOnlyOut = runProbe(padMirrorProbe, {
        source: 'mirror',
        codexHome,
        tokens: { accessToken: access, expiresAt },
      });
      const leasedPadOut = runProbe(padMirrorProbe, {
        source: 'mirror',
        codexHome,
        lease: { kind: 'oauth', provider: 'codex', leaseId: 'lease-49550', owner: 'owner-49550', issuedAt: now, expiresAt },
        tokens: { accessToken: access, expiresAt },
      });
      const nonMirrorPadOut = runProbe(padMirrorProbe, {
        source: 'local',
        codexHome,
        tokens: { accessToken: access, expiresAt },
      });
      const refreshPadOut = runProbe(padMirrorProbe, {
        source: 'mirror',
        codexHome,
        tokens: { accessToken: access, refreshToken: refresh, expiresAt },
      });
      const expiredPadOut = runProbe(padMirrorProbe, {
        source: 'mirror',
        codexHome,
        tokens: { accessToken: access, expiresAt: now - 3_600_000 },
      });
      const leasedLoginOut = runProbe(brainLoginProbe, {
        source: 'mirror',
        codexHome,
        lease: { kind: 'oauth', provider: 'codex', leaseId: 'lease-49550', owner: 'owner-49550', issuedAt: now, expiresAt },
        tokens: { accessToken: access, expiresAt },
      });

      const allOutputs = [accessOnlyOut, leasedPadOut, nonMirrorPadOut, refreshPadOut, leasedLoginOut];
      allOutputs.push(expiredPadOut);
      const expiredVerdict = (expiredPadOut.split('\n').find(line => line.startsWith('brain_mirror=')) ?? '(missing brain_mirror verdict)')
        .replaceAll(access, '[redacted]').replaceAll(refresh, '[redacted]');
      const expiredLogin = expiredPadOut.includes('brain_login=ok\n') ? 'brain_login=ok' : 'no brain_login=ok';
      const checks: Array<[string, boolean]> = [
        ['access-only mirror accepted by padMirrorProbe',
          accessOnlyOut.includes('brain_mirror=ready\n') && accessOnlyOut.includes('brain_lease=none\n') && accessOnlyOut.includes('brain_login=ok\n')],
        ['leased entry rejected by padMirrorProbe',
          leasedPadOut.includes('brain_mirror=invalid\n') && leasedPadOut.includes('brain_lease=unverified\n') && !leasedPadOut.includes('brain_login=ok\n')],
        ['non-mirror source rejected by padMirrorProbe',
          nonMirrorPadOut.includes('brain_mirror=invalid\n') && !nonMirrorPadOut.includes('brain_login=ok\n')],
        ['refresh token rejected by padMirrorProbe',
          refreshPadOut.includes('brain_mirror=invalid\n') && !refreshPadOut.includes('brain_login=ok\n')],
        [`expired access-only mirror: expected brain_mirror=expired and no brain_login=ok; observed ${expiredVerdict}, ${expiredLogin}`,
          expiredPadOut.includes('brain_mirror=expired\n') && !expiredPadOut.includes('brain_login=ok\n')],
        ['brainLoginProbe keeps leased mirror behavior',
          leasedLoginOut.includes('brain_mirror=ready\n') && leasedLoginOut.includes('brain_lease=ready\n') && leasedLoginOut.includes('brain_login=ok\n')],
        ['no synthetic credential in output',
          !allOutputs.some(s => s.includes(access) || s.includes(refresh))],
      ];

      for (const [name, ok] of checks) {
        ctx.recorder.event('security-fu-49550.check', { name, ok });
        if (!ok) return { ok: false, reason: name, diff: name };
      }
      return { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
