import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createMissionOutStore, createProcessAgentRunner, missionChildEnv } from '../../../agent-mission/mission-out.js';
import { readMissionWorkerEvents } from '../../../agent-mission/mission-worker-events.js';
import { STATIC_LEASE_COPY_FORMAT, staticLeaseCopyPath, staticLeaseMetaPath } from '../../../secret/static-lease-consumer.js';
import type { SimWorldScenario } from '../types.js';

export function writeSyntheticMissionLease(root: string, agent: 'codex' | 'claude', options: {
  expiresAt?: number;
  revoked?: boolean;
} = {}): string {
  const cacheName = agent === 'codex' ? 'openai_api_key' : 'anthropic_api_key';
  const copyPath = staticLeaseCopyPath(root, cacheName);
  const metaPath = staticLeaseMetaPath(root, cacheName);
  const value = `synthetic-${agent}-credential`;
  mkdirSync(dirname(copyPath), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(metaPath), { recursive: true, mode: 0o700 });
  writeFileSync(copyPath, value, { mode: 0o600 });
  writeFileSync(metaPath, JSON.stringify({
    format: STATIC_LEASE_COPY_FORMAT, kind: 'static', leaseId: `synthetic-${agent}`,
    id: cacheName, cacheName, target: root, copyPath, issuedAt: new Date().toISOString(),
    expiresAt: new Date(options.expiresAt ?? Date.now() + 60_000).toISOString(),
    ...(options.revoked ? { revokedAt: new Date().toISOString() } : {}),
  }), { mode: 0o600 });
  return value;
}

/** A synthetic native subscription login (key shape only) under a fake HOME — what `codex login` / `claude login` leave. */
export function writeSyntheticNativeLogin(home: string, agent: 'codex' | 'claude'): void {
  const dir = agent === 'codex' ? join(home, '.codex') : home;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, agent === 'codex' ? 'auth.json' : '.claude.json'), JSON.stringify(agent === 'codex'
    ? { auth_mode: 'chatgpt', tokens: { refresh_token: 'synthetic-refresh' } }
    : { oauthAccount: { accountUuid: 'synthetic' } }), { mode: 0o600 });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-ENV-ALLOWLIST-SECRET-LEASE',
  title: 'Mission processes admit only approved environment names; a native subscription login needs no key, otherwise only an active provider lease',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'mission-env-lease');
    const store = createMissionOutStore(root);
    const fail = (diff: string) => ({ ok: false as const, diff });
    for (const agent of ['codex', 'claude'] as const) {
      const record = store.create({ agent, prompt: 'synthetic', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
      const workerEnv = missionChildEnv(root, record.missionId, {
        PATH: '/bin', CODEX_API_KEY: 'ambient', OPENAI_API_KEY: 'ambient',
        ANTHROPIC_API_KEY: 'ambient', CLAUDE_CODE_OAUTH_TOKEN: 'ambient', MISSION_UNKNOWN: 'ambient',
      });
      if (workerEnv.PATH !== '/bin' || Object.values(workerEnv).includes('ambient')) return fail('Worker environment violated its allowlist');
      const value = `synthetic-${agent}-credential`;
      let launches = 0;
      let childEnv: NodeJS.ProcessEnv | undefined;
      const scriptedSpawn = ((_command: string, _args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
        launches++;
        childEnv = options.env;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        const child = Object.assign(new EventEmitter(), { stdout, stderr });
        queueMicrotask(() => {
          stderr.write(`synthetic diagnostic: ${value}\n`);
          stdout.write(`{"kind":"tool","name":"synthetic diagnostic","phase":"end","summary":"\\u0073${value.slice(1)}"}\n`);
          child.emit('close', 0);
        });
        return child;
      }) as unknown as typeof spawn;
      // A host with no native login: only the instance lease can start the CLI.
      const run = createProcessAgentRunner(root, scriptedSpawn, { PATH: '/bin', HOME: join(root, `no-login-${agent}`) });
      try { await run(record, 'synthetic'); return fail(`${agent} started without a lease`); }
      catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith(`Missing ${agent} credential lease.`)) {
          return fail(`${agent} did not report the missing lease`);
        }
      }
      writeSyntheticMissionLease(root, agent);
      const result = await run(record, 'synthetic');
      const allowed = agent === 'codex' ? 'CODEX_API_KEY' : 'ANTHROPIC_API_KEY';
      const forbidden = agent === 'codex' ? 'ANTHROPIC_API_KEY' : 'CODEX_API_KEY';
      if (childEnv?.[allowed] !== value || childEnv?.[forbidden] !== undefined) return fail(`${agent} received incorrect credentials`);
      const events = readMissionWorkerEvents(root, record.missionId);
      if (JSON.stringify([result, events]).includes(value)) return fail(`${agent} leaked a credential in diagnostics`);
      if (!events.some(({ event }) => event.kind === 'tool' && event.summary === '[redacted]')) return fail(`${agent} did not redact the decoded diagnostic`);
      for (const state of ['expired', 'revoked'] as const) {
        writeSyntheticMissionLease(root, agent, state === 'expired' ? { expiresAt: 0 } : { revoked: true });
        try { await run(record, 'synthetic'); return fail(`${agent} accepted a ${state} lease`); }
        catch (error) {
          if (!(error instanceof Error) || !('reason' in error) || error.reason !== state) return fail(`${agent} did not surface the ${state} lease`);
        }
      }
      if (launches !== 1) return fail(`${agent} spawned with an invalid lease`);

      // MISSION-LEASE-NATIVE: a host with the native subscription login runs with no lease at all (even beside a revoked one)
      // and never receives a static API key (대표 subscriptions as-is).
      const home = join(root, `native-${agent}`);
      writeSyntheticNativeLogin(home, agent);
      const nativeRun = createProcessAgentRunner(root, scriptedSpawn, { PATH: '/bin', HOME: home });
      await nativeRun(record, 'synthetic');
      const launchesNow: number = launches; // widen: the earlier `!== 1` guard narrowed `launches` to 1
      if (launchesNow !== 2) return fail(`${agent} did not start on its native login`);
      if (childEnv?.CODEX_API_KEY !== undefined || childEnv?.ANTHROPIC_API_KEY !== undefined) return fail(`${agent} native login run received a static key`);
      if (childEnv?.HOME !== home) return fail(`${agent} native login run lost its HOME`);
    }
    return { ok: true };
  },
}];
