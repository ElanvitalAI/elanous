// SECURITY-FU-49354 review: PR #49354 (834a49110ea46ee54f972a314b15aa05fe20e60d) was scored 1 >= 0.6 (class secret)
// for introducing src/secret/codex-cli-mirror.ts and wiring brainLoginProbe, mirrorHome, and sweepReadiness.
// Review of #49354 and current main: inspectMirror enforces lstatSync non-symlink checks, account regex validation,
// refresh-token/OPENAI_API_KEY rejection, expiry/revocation enforcement, and access-token equality; brainLoginProbe
// runs codex login status with stdio ignored only when ready/absent and never prints credentials; applyCodexCliHome
// on main has since been further hardened with policy decisions. Close with documented review and this proof scene.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { brainLoginProbe, CODEX_LEASE_REMOTE_DIR, mirrorHome } from '../../../secret/codex-cli-mirror.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SECURITY-FU-49354-PROOF',
    title: 'Review #49354 access-only Codex mirror security invariants',
    async run(ctx) {
      const root = join(ctx.universeRoot, `security-fu-49354-${ctx.seed}-${ctx.engine}`);
      const home = join(root, 'home');
      const dir = join(home, CODEX_LEASE_REMOTE_DIR);
      const codexHome = join(dir, 'codex-default');
      const bin = join(root, 'bin');
      const secret = 'synthetic-access-49354-secret';
      const refresh = 'synthetic-refresh-49354-secret';
      const apiKey = 'synthetic-apikey-49354-secret';
      const pathEnv = `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ''}`;

      const writeMirror = (storeObj: unknown, cliObj: unknown) => {
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(codexHome, { recursive: true });
        writeFileSync(join(dir, 'auth.json'), JSON.stringify(storeObj), { mode: 0o600 });
        writeFileSync(join(codexHome, 'auth.json'), JSON.stringify(cliObj), { mode: 0o600 });
      };

      const runProbe = () => {
        const r = spawnSync('sh', ['-c', brainLoginProbe], {
          encoding: 'utf8',
          env: { ...process.env, HOME: home, PATH: pathEnv, ELANOUS_CODEX_ACCOUNT: '' },
        });
        if (r.status !== 0) throw new Error(`probe failed rc=${r.status}: ${r.stderr}`);
        return r.stdout + r.stderr;
      };

      const runSweep = async (relay = false) => {
        const report = await sweepReadiness({
          hosts: [{
            host: 'fixture-worker',
            roles: ['hand'],
            hq: false,
            paid: true,
            paidApproved: true,
            health: 'healthy',
            priority: 1,
            ncpu: null,
            note: null,
            source: 'ledger',
            ...(relay ? { tags: ['billing:spot'] } : {}),
          }],
          policy: loadReadinessPolicy(),
          now: () => new Date(),
          done: null,
          inboxRoot: root,
          writeRows: rows => rows.length,
          ssh: async (_, script) => {
            const r = spawnSync('sh', ['-c', script.includes(brainLoginProbe) ? brainLoginProbe : script], {
              encoding: 'utf8',
              env: { ...process.env, HOME: home, PATH: pathEnv, ELANOUS_CODEX_ACCOUNT: '' },
            });
            return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: Date.now(), endMs: Date.now() };
          },
        });
        return report.results[0]!;
      };

      try {
        mkdirSync(bin, { recursive: true });
        writeFileSync(join(bin, 'codex'), '#!/bin/sh\n[ "$1" = login ] && [ "$2" = status ] && [ -r "$CODEX_HOME/auth.json" ]\n', { mode: 0o755 });

        const validExpires = Date.now() + 3_600_000;
        const validStore = {
          providers: {
            'openai-codex': {
              source: 'mirror',
              codexHome,
              tokens: { accessToken: secret, expiresAt: validExpires, refreshToken: '' },
            },
          },
        };
        const validCli = { auth_mode: 'chatgpt', tokens: { access_token: secret, refresh_token: '' } };

        // 1. Absent mirror returns undefined and brain_mirror=absent
        rmSync(home, { recursive: true, force: true });
        mkdirSync(home, { recursive: true });
        const absentOut = runProbe();
        const absentHome = mirrorHome(home);

        // 2. Valid access-only mirror passes mirrorHome, brainLoginProbe, and sweepReadiness
        writeMirror(validStore, validCli);
        const readyOut = runProbe();
        const readyHome = mirrorHome(home);
        const readySweep = await runSweep();

        // 3. Refresh token in CLI auth.json or OPENAI_API_KEY is rejected
        writeMirror(validStore, { auth_mode: 'chatgpt', tokens: { access_token: secret, refresh_token: refresh } });
        const refreshOut = runProbe();
        let refreshThrew = '';
        try { mirrorHome(home); } catch (e) { refreshThrew = (e as Error).message; }
        const refreshSweep = await runSweep();

        writeMirror(validStore, { auth_mode: 'chatgpt', OPENAI_API_KEY: apiKey, tokens: { access_token: secret } });
        const apiKeyOut = runProbe();

        // 4. Expired or revoked lease is rejected
        const marker = { kind: 'oauth', provider: 'codex', owner: 'hq', leaseId: 'l-1', issuedAt: Date.now() - 10_000, expiresAt: validExpires };
        writeMirror({ providers: { 'openai-codex': { ...validStore.providers['openai-codex'], lease: { ...marker, expiresAt: 1 } } } }, validCli);
        const expiredOut = runProbe();
        let expiredThrew = '';
        try { mirrorHome(home); } catch (e) { expiredThrew = (e as Error).message; }

        writeMirror({ providers: { 'openai-codex': { ...validStore.providers['openai-codex'], lease: { ...marker, revokedAt: Date.now() } } } }, validCli);
        const revokedOut = runProbe();
        let revokedThrew = '';
        try { mirrorHome(home); } catch (e) { revokedThrew = (e as Error).message; }

        // 5. Symlinked auth.json and path-traversal account fail closed
        writeMirror(validStore, validCli);
        rmSync(join(codexHome, 'auth.json'));
        const decoy = join(root, 'decoy.json');
        writeFileSync(decoy, JSON.stringify(validCli));
        symlinkSync(decoy, join(codexHome, 'auth.json'));
        const symlinkOut = runProbe();
        let traversalThrew = '';
        try { mirrorHome(home, '../escape'); } catch (e) { traversalThrew = (e as Error).message; }

        // 6. Edge: relay worker with invalid local mirror is not marked mirrorFailure
        const relaySweep = await runSweep(true);

        const outputs = [absentOut, readyOut, refreshOut, apiKeyOut, expiredOut, revokedOut, symlinkOut, refreshThrew, expiredThrew, revokedThrew, traversalThrew, JSON.stringify(readySweep), JSON.stringify(refreshSweep)];
        const leaked = outputs.some(s => s.includes(secret) || s.includes(refresh) || s.includes(apiKey));

        const checks: Array<[string, boolean]> = [
          ['absent mirror returns undefined and absent status', absentHome === undefined && absentOut.includes('brain_mirror=absent\n')],
          ['valid access-only mirror passes mirrorHome, probe, and sweep', readyHome === codexHome && readyOut.includes('brain_mirror=ready\n') && readyOut.includes('brain_login=ok\n') && readySweep.passed?.includes('brain_login') === true],
          ['refreshToken and OPENAI_API_KEY in mirror are rejected', refreshOut.includes('brain_mirror=invalid\n') && !refreshOut.includes('brain_login=ok\n') && refreshThrew.includes('invalid') && refreshSweep.mirrorFailure === 'invalid' && refreshSweep.brainAuth === 'missing' && apiKeyOut.includes('brain_mirror=invalid\n')],
          ['expired and revoked leases are rejected', expiredOut.includes('brain_mirror=expired\n') && !expiredOut.includes('brain_login=ok\n') && expiredThrew.includes('expired') && revokedOut.includes('brain_mirror=revoked\n') && !revokedOut.includes('brain_login=ok\n') && revokedThrew.includes('revoked')],
          ['symlinked auth.json and path-traversal account fail closed', symlinkOut.includes('brain_mirror=invalid\n') && !symlinkOut.includes('brain_login=ok\n') && traversalThrew.includes('invalid')],
          ['no synthetic credential material in any output or error', !leaked],
          ['relay worker ignores invalid local mirror', relaySweep.mirrorFailure === undefined],
        ];

        for (const [name, ok] of checks) {
          ctx.recorder.event('security-fu-49354.check', { name, ok });
          if (!ok) return simWorldFailure(name, name);
        }
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
