import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SshPort } from '../../../kit/host-readiness/live.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { brainLoginProbe, CODEX_LEASE_REMOTE_DIR } from '../../../secret/codex-cli-mirror.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const now = new Date('2026-12-23T03:00:00.000Z');
  const policy = loadReadinessPolicy();
  const inboxRoot = join(ctx.universeRoot, 'inbox');
  const fakeHome = join(ctx.universeRoot, 'home-aws10');
  const mirrorDir = join(fakeHome, CODEX_LEASE_REMOTE_DIR);
  mkdirSync(join(mirrorDir, 'codex-default'), { recursive: true });
  writeFileSync(join(mirrorDir, 'auth.json'), JSON.stringify({ version: 1, providers: { grok: { source: 'mirror', tokens: { accessToken: 'g-tok' } } } }));
  writeFileSync(join(mirrorDir, 'codex-default', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'stale' } }));

  const hostFact: HostFact = {
    host: 'aws10',
    roles: ['gate', 'test'],
    tags: ['billing:fixed', 'role:gate', 'role:test'],
    hq: false,
    paid: true,
    paidApproved: true,
    state: 'active',
    registryHealth: 'ready',
    health: 'healthy',
    priority: 1,
    ncpu: null,
    note: null,
    source: 'ledger',
  };

  let failCleanup = false;
  const env = { ...process.env, HOME: fakeHome, ELANOUS_CODEX_ACCOUNT: '', PATH: `${dirname(process.execPath)}:${process.env.PATH}` };
  const ssh: SshPort = async (_host, script) => {
    const startMs = now.getTime();
    if (script.includes(brainLoginProbe)) {
      const probe = spawnSync('sh', ['-c', brainLoginProbe], { env, encoding: 'utf8' });
      const base = [
        `epoch=${Math.floor(startMs / 1000)}`, 'tailnet=ok', 'node=v26.0.0', 'bun=1', 'git=2',
        'disk_free_kb=1000000000', 'mem_total_kb=100000000', 'native=ok', 'repo=/repo', 'work_tree=true',
        'codex=ok', 'gate_runtime=ok', 'git_name=worker', 'git_email=worker@example.invalid', 'node_modules=ok',
      ].join('\n');
      return { status: 0, stdout: `${base}\n${probe.stdout}`, stderr: probe.stderr ?? '', startMs, endMs: startMs + 10 };
    }
    if (failCleanup) return { status: 1, stdout: '', stderr: 'cleanup failed', startMs, endMs: startMs + 10 };
    const r = spawnSync('sh', ['-c', script], { env, encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', startMs, endMs: startMs + 10 };
  };

  const apply = liveApply(policy, ssh);
  const sweep = () => sweepReadiness({
    hosts: [hostFact], policy, done: null, inboxRoot, now: () => now, tipEpoch: null,
    ssh, apply, writeRows: rows => rows.length,
  });

  // 1. First sweep on non-mirror host with invalid codex mirror: cleans stale codex mirror, preserves grok, records 0 mirror failures.
  const first = await sweep();
  const second = await sweep();
  const mirrorFailuresAfterClean = failures(inboxRoot).filter(f => f.line.includes('Codex CLI mirror'));
  if (first.results[0]?.mirrorFailure || second.results[0]?.mirrorFailure || mirrorFailuresAfterClean.length > 0) {
    return fail('stale-invalid-mirror-not-cleaned', {
      firstMirrorFailure: first.results[0]?.mirrorFailure,
      firstActions: first.results[0]?.actions,
      secondMirrorFailure: second.results[0]?.mirrorFailure,
      inbox: mirrorFailuresAfterClean.map(f => ({ line: f.line, count: f.count })),
    });
  }
  if (existsSync(join(mirrorDir, 'codex-default'))) return fail('codex-default-still-present', {});
  const savedProviders = JSON.parse(readFileSync(join(mirrorDir, 'auth.json'), 'utf8')).providers ?? {};
  if (!savedProviders.grok) return fail('grok-mirror-wiped', { savedProviders });

  // 2. Empty/lock-only cli-mirror dir (no auth.json, no codex-default, no codex-accounts) must read absent, not invalid.
  const lockOnlyHome = join(ctx.universeRoot, 'home-lock-only');
  mkdirSync(join(lockOnlyHome, CODEX_LEASE_REMOTE_DIR), { recursive: true });
  writeFileSync(join(lockOnlyHome, CODEX_LEASE_REMOTE_DIR, 'remote-codex-mirror.lock.guard'), 'flock-v2');
  const lockProbe = spawnSync('sh', ['-c', brainLoginProbe], { env: { ...env, HOME: lockOnlyHome }, encoding: 'utf8' });
  if (!lockProbe.stdout.includes('brain_mirror=absent')) {
    return fail('lock-only-dir-read-invalid', { stdout: lockProbe.stdout });
  }

  // 3. A failed cleanup must never be read as success: failure is recorded and verification:failed is set.
  mkdirSync(join(mirrorDir, 'codex-default'), { recursive: true });
  writeFileSync(join(mirrorDir, 'codex-default', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'stale' } }));
  failCleanup = true;
  const failed = await sweep();
  const mirrorFailuresAfterFail = failures(inboxRoot).filter(f => f.line.includes('Codex CLI mirror'));
  if (!failed.results[0]?.mirrorFailure || !failed.results[0]?.actions?.includes('verification:failed') || mirrorFailuresAfterFail.length === 0) {
    return fail('failed-cleanup-swallowed', { result: failed.results[0], inbox: mirrorFailuresAfterFail });
  }

  ctx.recorder.event('codex-mirror-invalid-cleaned', { firstActions: first.results[0]?.actions, mirrorFailuresAfterClean: mirrorFailuresAfterClean.length });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-866B4F5A0378494DE1E4-1698-PROOF',
  title: 'Non-mirror host cleans stale invalid Codex CLI mirror and lock-only mirror dir reads absent',
  run,
}];
