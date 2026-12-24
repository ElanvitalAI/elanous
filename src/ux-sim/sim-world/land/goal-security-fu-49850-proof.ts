// SECURITY-FU-49850 review: the check score was a path hit, not a reported exploit.
// #49850's sole scored secret path changed the SSH login probe to honor the selected
// account. inspectMirror validates the account, access-only token, expiry, home and
// CLI binding before the probe emits status; neither the store nor tokens are printed.
// Close the scored change without a product fix: the selected account is checked and
// the pre-existing unpinned path remains intact. This does not certify other paths.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { brainLoginProbe, CODEX_LEASE_REMOTE_DIR } from '../../../secret/codex-cli-mirror.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-49850-PROOF',
  title: 'Review the pinned Codex mirror login without exposing credentials',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'security-fu-49850-home');
    const dir = join(home, CODEX_LEASE_REMOTE_DIR), bin = join(home, 'bin');
    const secret = 'synthetic-access-token-49850';
    try {
      mkdirSync(join(dir, 'codex-accounts', 'alpha'), { recursive: true });
      mkdirSync(join(dir, 'codex-accounts', 'beta'), { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const entry = (expiresAt: number) => ({ source: 'mirror', tokens: { accessToken: secret, expiresAt } });
      const expiry = Date.now() + 3600000;
      const store = { providers: { 'openai-codex:alpha': entry(expiry), 'openai-codex:beta': entry(0) } };
      writeFileSync(join(dir, 'auth.json'), JSON.stringify(store));
      for (const account of ['alpha', 'beta']) writeFileSync(join(dir, 'codex-accounts', account, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: secret } }));
      const probe = (account: string) => {
        const r = spawnSync('sh', ['-c', brainLoginProbe], { encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ''}`, ELANOUS_CODEX_ACCOUNT: account } });
        if (r.status !== 0) throw new Error('probe failed');
        return r.stdout;
      };
      const alpha = probe('alpha'), beta = probe('beta'), unpinned = probe(''), missing = probe('missing');
      const checks: Array<[string, boolean]> = [
        ['selected valid account', alpha.includes('brain_mirror=ready\n') && alpha.includes('brain_login=ok\n')],
        ['selected expired account cannot borrow first account', beta.includes('brain_mirror=expired\n') && !beta.includes('brain_login=ok\n')],
        ['unpinned behavior', unpinned.includes('brain_mirror=ready\n') && unpinned.includes('brain_login=ok\n')],
        ['unknown account fails closed', !missing.includes('brain_login=ok\n')],
        ['no synthetic credential in output', ![alpha, beta, unpinned, missing].some(s => s.includes(secret))],
      ];
      for (const [name, ok] of checks) {
        ctx.recorder.event('security-fu-49850.check', { name, ok });
        if (!ok) return { ok: false, reason: name, diff: name };
      }
      return { ok: true };
    } finally { rmSync(home, { recursive: true, force: true }); }
  },
}];
