// SECURITY-FU-49536 — post-land security follow-up for #49536 (GROK-AUTH-MIRROR-KEY · check score 1 · class secret ·
// src/grok/credential.ts, src/grok/cli-policy.ts, src/task-agent/parent-host.ts, graphs/policies/grok-cli.yaml).
// Review result: closed with a documented reason, no product code change.
//   · graphs/policies/grok-cli.yaml holds only the public OAuth client_id (never a secret or account credential).
//   · grokLoginProbe() strips XAI_API_KEY / GROK_API_KEY / GROK_CODE_XAI_API_KEY from child env, reads ~/.grok/auth.json
//     only for boolean key presence, and emits only brain_login=<enum> and brain_auth=ok|missing (no token/raw output).
//   · installRemoteGrokAccess / installRemoteProviderAccessMirrors pass tokens over stdin (never argv), enforce 0o700 dir
//     and 0o600 file modes (0o400 for shared mirror store), refuse spot hosts, and never copy refresh_token.
//   · readGrokCredential / refreshGrokSubscriptionToken refuse expired/near-expired mirrored tokens and never refresh mirrors.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { refreshGrokSubscriptionToken, resolveGrokCredential } from '../../../grok/credential.js';
import { loadReadinessPolicy, parseProbe } from '../../../kit/host-readiness/index.js';
import { sweepHostSync } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { installRemoteGrokAccess, installRemoteProviderAccessMirrors } from '../../../task-agent/parent-host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CANONICAL_KEY = 'https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828';
const LEGACY_KEY = 'https://auth.x.ai::hq-mirror';
const SYNTHETIC_ACCESS = 'synthetic-grok-access-token-49536';
const SYNTHETIC_API_KEY = 'synthetic-xai-api-key-49536';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SECURITY-FU-49536-PROOF',
    title: 'PR #49536 Grok mirror auth & readiness keeps secrets off argv/stdout/disk-world',
    async run(ctx) {
      const home = join(ctx.universeRoot, 'home');
      const bin = join(ctx.universeRoot, 'bin');
      const seatState = join(ctx.universeRoot, 'seat-state');
      const fleetDir = join(seatState, 'RES', 'graph-state', 'spot-workers');
      mkdirSync(home, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'package.json'), JSON.stringify({ type: 'commonjs' }));
      mkdirSync(fleetDir, { recursive: true });
      writeFileSync(join(fleetDir, 'fleet.json'), JSON.stringify({
        workers: [
          { host: 'spot-worker-49536', market: 'spot' },
          { host: 'synthetic-worker-49536', market: 'on-demand' },
        ],
      }));
      const prevSeatState = process.env.ELANOUS_SEAT_STATE;
      const prevMissionCtx = process.env.ELANOUS_MISSION_CONTEXT;
      process.env.ELANOUS_SEAT_STATE = seatState;
      delete process.env.ELANOUS_MISSION_CONTEXT;
      try {

      writeFileSync(join(bin, 'grok'), `#!/usr/bin/env node
const fs = require('node:fs'), home = process.env.HOME;
if (process.argv[2] === '--version') { console.log('grok 1.0.112'); process.exit(0); }
if (process.env.XAI_API_KEY || process.env.GROK_API_KEY || process.env.GROK_CODE_XAI_API_KEY) process.exit(7);
const auth = JSON.parse(fs.readFileSync(home + '/.grok/auth.json', 'utf8'));
if (!auth[${JSON.stringify(CANONICAL_KEY)}]?.key) { console.error('Not signed in'); process.exit(1); }
console.log('OK');
`, { mode: 0o700 });

      for (const name of ['eln', 'elanous', 'codex', 'gh', 'tailscale', 'docker', 'sudo']) {
        writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
      }
      chmodSync(join(bin, 'grok'), 0o700);

      const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}`, XAI_API_KEY: SYNTHETIC_API_KEY,
        GROK_API_KEY: SYNTHETIC_API_KEY, GROK_CODE_XAI_API_KEY: SYNTHETIC_API_KEY };
      const shell = (_host: string, script: string, _timeout: number, stdin?: string) => {
        if (script.includes(SYNTHETIC_ACCESS)) {
          throw new Error('secret leaked into ssh command argv/script');
        }
        const r = spawnSync('/bin/sh', ['-c', script], { env, input: stdin, encoding: 'utf8', timeout: 15_000 });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr };
      };

      const target = { host: 'synthetic-worker-49536', cwd: home };
      const futureMs = Date.now() + 3_600_000;
      const futureIso = new Date(futureMs).toISOString();

      // C1a: spot host is refused; both mirror writers keep secret off argv, write 0600 auth.json without refresh_token
      let spotRefused = false;
      try { installRemoteGrokAccess({ host: 'spot-worker-49536', cwd: home }, { key: SYNTHETIC_ACCESS, expiresAt: futureIso }, shell); }
      catch { spotRefused = true; }
      if (!spotRefused) {
        return simWorldFailure('spot host was not refused by installRemoteGrokAccess', 'expected throw');
      }
      installRemoteGrokAccess(target, { key: SYNTHETIC_ACCESS, expiresAt: futureIso }, shell);
      const authPath = join(home, '.grok', 'auth.json');
      const mode1 = statSync(authPath).mode & 0o777;
      const parsed1 = JSON.parse(readFileSync(authPath, 'utf8')) as Record<string, { key?: string; refresh_token?: string; source?: string }>;
      if (mode1 !== 0o600 || parsed1[CANONICAL_KEY]?.key !== SYNTHETIC_ACCESS || parsed1[CANONICAL_KEY]?.refresh_token || parsed1[CANONICAL_KEY]?.source !== 'mirror') {
        return simWorldFailure('installRemoteGrokAccess violated secret/mode contract', `mode=${mode1.toString(8)} scope=${JSON.stringify(parsed1[CANONICAL_KEY])}`);
      }

      installRemoteProviderAccessMirrors(target, [{ provider: 'grok', access: SYNTHETIC_ACCESS, expiresAt: futureMs }], shell);
      const mode2 = statSync(authPath).mode & 0o777;
      const parsed2 = JSON.parse(readFileSync(authPath, 'utf8')) as Record<string, { key?: string; refresh_token?: string; source?: string }>;
      if (mode2 !== 0o600 || parsed2[CANONICAL_KEY]?.key !== SYNTHETIC_ACCESS || parsed2[CANONICAL_KEY]?.refresh_token !== '' || parsed2[CANONICAL_KEY]?.source !== 'mirror') {
        return simWorldFailure('installRemoteProviderAccessMirrors violated secret/mode contract', `mode=${mode2.toString(8)} scope=${JSON.stringify(parsed2[CANONICAL_KEY])}`);
      }

      // C1b: readiness probe strips API keys, never emits secret to stdout, returns brain_login=ok
      const policy = loadReadinessPolicy();
      const fact: HostFact = {
        host: target.host, state: 'active', roles: ['hand'], tags: ['brain:grok'],
        paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 0, ncpu: 1, note: null, source: 'ledger',
      };
      let measured = '';
      sweepHostSync(
        { policy: { ...policy, sweep: { ...policy.sweep, pathPrefix: bin } }, done: null, now: () => new Date() },
        fact,
        (host, script, timeout) => {
          const r = shell(host, script, timeout);
          measured = r.stdout;
          return { ...r, startMs: 0, endMs: 1 };
        },
      );
      if (measured.includes(SYNTHETIC_ACCESS) || measured.includes(SYNTHETIC_API_KEY)) {
        return simWorldFailure('readiness probe leaked secret to stdout', measured);
      }
      const parsedProbe = parseProbe(measured);
      if (parsedProbe.brain_login !== 'ok' || parsedProbe.brain_auth !== 'ok') {
        return simWorldFailure('readiness probe failed on valid mirror', JSON.stringify(parsedProbe));
      }

      // C1c: mirrored credential cannot be refreshed and near-expired mirror is rejected
      let refreshCalls = 0;
      const refreshOutcome = refreshGrokSubscriptionToken({ home, execImpl: () => { refreshCalls++; throw new Error('mirror must not refresh'); } });
      if (refreshOutcome !== 'no-credential' || refreshCalls !== 0) {
        return simWorldFailure('mirrored credential attempted refresh', `outcome=${refreshOutcome} calls=${refreshCalls}`);
      }
      const validCred = resolveGrokCredential({ home, env: {} as NodeJS.ProcessEnv });
      if (!validCred || validCred.kind !== 'subscription' || validCred.token !== SYNTHETIC_ACCESS) {
        return simWorldFailure('fresh mirrored credential not resolved', JSON.stringify(validCred));
      }
      writeFileSync(authPath, JSON.stringify({
        [CANONICAL_KEY]: { source: 'mirror', key: SYNTHETIC_ACCESS, expires_at: new Date(Date.now() + 30_000).toISOString(), refresh_token: '' },
      }), { mode: 0o600 });
      const expiringCred = resolveGrokCredential({ home, env: {} as NodeJS.ProcessEnv });
      if (expiringCred !== null) {
        return simWorldFailure('near-expired mirrored credential was accepted', JSON.stringify(expiringCred));
      }

      // E1: outside the scored path — non-mirrored local token resolves; legacy key triggers grok-auth-key-mismatch
      writeFileSync(authPath, JSON.stringify({
        [LEGACY_KEY]: { key: SYNTHETIC_ACCESS },
      }), { mode: 0o600 });
      sweepHostSync(
        { policy: { ...policy, sweep: { ...policy.sweep, pathPrefix: bin } }, done: null, now: () => new Date() },
        fact,
        (host, script, timeout) => {
          const r = shell(host, script, timeout);
          measured = r.stdout;
          return { ...r, startMs: 0, endMs: 1 };
        },
      );
      if (parseProbe(measured).brain_login !== 'grok-auth-key-mismatch') {
        return simWorldFailure('legacy key did not report grok-auth-key-mismatch', measured);
      }

      // A blank canonical key is not a credential, even if the CLI would accept it.
      writeFileSync(authPath, JSON.stringify({ [CANONICAL_KEY]: { key: '   ' } }), { mode: 0o600 });
      sweepHostSync(
        { policy: { ...policy, sweep: { ...policy.sweep, pathPrefix: bin } }, done: null, now: () => new Date() },
        fact,
        (host, script, timeout) => {
          const r = shell(host, script, timeout);
          measured = r.stdout;
          return { ...r, startMs: 0, endMs: 1 };
        },
      );
      const blankLogin = parseProbe(measured).brain_login;
      if (blankLogin !== 'grok-not-signed-in') {
        return simWorldFailure('blank canonical key: expected brain_login=grok-not-signed-in', `observed brain_login=${blankLogin}`);
      }

      ctx.recorder.event('security-fu-49536.verified', {
        mode1,
        mode2,
        brainLoginOk: parsedProbe.brain_login,
        refreshOutcome,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 2 });
      return { ok: true };
      } finally {
        if (prevSeatState === undefined) delete process.env.ELANOUS_SEAT_STATE;
        else process.env.ELANOUS_SEAT_STATE = prevSeatState;
        if (prevMissionCtx === undefined) delete process.env.ELANOUS_MISSION_CONTEXT;
        else process.env.ELANOUS_MISSION_CONTEXT = prevMissionCtx;
      }
    },
  },
];
