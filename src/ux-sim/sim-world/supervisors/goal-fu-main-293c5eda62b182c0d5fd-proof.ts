import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODEX_LEASE_REMOTE_DIR, padMirrorProbe } from '../../../secret/codex-cli-mirror.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LIVE_LEASE_REJECTED = 'brain_mirror=invalid\nbrain_lease=unverified';
const UNLEASED_MIRROR_READY = 'brain_mirror=ready\nbrain_lease=none';
// Disable the real access-only gate in the serialized probe; do not copy its product logic into the scene.
const DISABLE_ACCESS_ONLY = 'process.env.ELANOUS_CODEX_ACCOUNT, true);';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-293C5EDA62B182C0D5FD-PROOF',
  title: 'Remote pad probe rejects live OAuth leases without access data',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, CODEX_LEASE_REMOTE_DIR);
    const home = join(dir, 'codex-default');
    const access = 'synthetic-access-token-never-printed';
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: access } }));
    writeFileSync(join(root, 'codex'), '#!/bin/sh\\ntest -f "$CODEX_HOME/auth.json"', { mode: 0o700 });

    const runProbe = (script: string, lease?: object) => {
      const issuedAt = Date.now() - 1_000;
      const expiresAt = issuedAt + 60_000;
      const entry = { source: 'mirror', codexHome: home, lease, tokens: { accessToken: access, expiresAt } };
      writeFileSync(join(dir, 'auth.json'), JSON.stringify({ providers: { 'openai-codex': entry } }));
      try {
        return { ok: true, output: execFileSync('sh', ['-c', script], {
          encoding: 'utf8',
          env: { ...process.env, HOME: root, PATH: root + ':' + (process.env.PATH ?? '') },
        }).trim() };
      } catch (error) {
        return { ok: false, output: '', error: error instanceof Error ? error.message : String(error) };
      }
    };
    const lease = { kind: 'oauth', provider: 'codex', leaseId: 'synthetic-lease', owner: 'synthetic-owner',
      issuedAt: Date.now() - 1_000, expiresAt: Date.now() + 60_000 };
    const live = runProbe(padMirrorProbe, lease);
    const noLease = runProbe(padMirrorProbe);
    const disabledProbe = padMirrorProbe.replace(DISABLE_ACCESS_ONLY, 'process.env.ELANOUS_CODEX_ACCOUNT, false);');
    const disabled = runProbe(disabledProbe, lease);

    ctx.recorder.event('remote-pad-probe.live-lease', {
      entryPoint: 'padMirrorProbe',
      rejected: live.ok && live.output === LIVE_LEASE_REJECTED,
      accessDataPrinted: live.ok && live.output.includes(access),
      output: live.output,
    });
    ctx.recorder.event('remote-pad-probe.no-lease', {
      ready: noLease.ok && noLease.output === UNLEASED_MIRROR_READY,
      output: noLease.output,
    });
    ctx.recorder.event('remote-pad-probe.repair-disabled', {
      mutationApplied: disabledProbe !== padMirrorProbe,
      mutationFails: disabled.ok && disabled.output !== LIVE_LEASE_REJECTED,
      output: disabled.output,
    });

    const failures: string[] = [];
    if (!live.ok || live.output !== LIVE_LEASE_REJECTED) failures.push(`live lease: expected ${LIVE_LEASE_REJECTED}; observed ${live.ok ? live.output : live.error}`);
    if (live.ok && live.output.includes(access)) failures.push('live lease: access data was printed');
    if (!noLease.ok || noLease.output !== UNLEASED_MIRROR_READY) failures.push(`no lease: expected ${UNLEASED_MIRROR_READY}; observed ${noLease.ok ? noLease.output : noLease.error}`);
    if (disabledProbe === padMirrorProbe) failures.push('repair-disabled mutation did not change the real probe');
    if (!disabled.ok || disabled.output === LIVE_LEASE_REJECTED) failures.push(`repair-disabled: expected rejection to fail; observed ${disabled.ok ? disabled.output : disabled.error}`);
    return failures.length ? simWorldFailure(failures.join(' | ')) : { ok: true };
  },
}];
