// SECURITY-FU-49927: the landed squash f5b67fa6fa touches the secret path because it adds
// mirror enumeration and process-account observation. The supplied PR head is not in this
// checkout. Review: enumeration returns only verdicts and verified directories; the process
// probe returns account names, not environments. No further fix is needed for these paths;
// this is not a claim about every possible host or a full security audit.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODEX_LEASE_REMOTE_DIR, codexMirrorHomes, mirrorHome, runningCodexAccounts } from '../../../secret/codex-cli-mirror.js';
import { security4Hits } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-49927-PROOF',
  title: 'Review the Codex mirror secret boundary',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'host');
    const dir = join(root, CODEX_LEASE_REMOTE_DIR);
    const home = join(dir, 'codex-default');
    mkdirSync(home, { recursive: true });
    const secret = 'synthetic-access-never-output';
    const write = (expiry: number, refresh?: string) => {
      writeFileSync(join(dir, 'auth.json'), JSON.stringify({ providers: { 'openai-codex': { source: 'mirror', tokens: { accessToken: secret, expiresAt: expiry, ...(refresh ? { refreshToken: refresh } : {}) } } } }));
      writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: secret } }));
    };
    write(Date.now() + 3600000);
    const good = codexMirrorHomes(root, ['default', 'other']);
    const selected = mirrorHome(root, 'default');
    write(Date.now() - 1);
    const expired = codexMirrorHomes(root, ['default']);
    write(Date.now() + 3600000, 'synthetic-refresh');
    const refresh = codexMirrorHomes(root, ['default']);
    const fake = {
      readdirSync: () => ['12', '13'],
      readFileSync: (path: string) => path.endsWith('/cmdline') ? (path.includes('/12/') ? '/usr/bin/codex\0exec\0' : '/usr/bin/other\0') : `CODEX_HOME=${home}\0TOKEN=${secret}\0`,
    } as unknown as typeof import('node:fs');
    const accounts = runningCodexAccounts(fake, { default: [home] });
    const checks = {
      'scored secret path': JSON.stringify(security4Hits(['src/secret/codex-cli-mirror.ts'])) === JSON.stringify(['secret:src/secret/codex-cli-mirror.ts']),
      'valid mirror and unrelated missing account': good?.status.default === 'ready' && good?.status.other === 'absent' && selected === home,
      'expired and refresh-bearing mirrors refused': expired?.status.default === 'expired' && refresh?.status.default === 'invalid',
      'process observation reveals account only': JSON.stringify(accounts) === '["default"]' && !JSON.stringify({ good, expired, refresh, accounts }).includes(secret),
    };
    ctx.recorder.event('security-fu-49927.review', checks);
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, reason: failed.join('; '), diff: JSON.stringify(checks) } : { ok: true };
  },
}];
