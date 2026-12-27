import { afterEach, expect, test } from 'bun:test';
import { execFileSync, type spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createMissionOutStore, createProcessAgentRunner, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { missionScratchProbe, registerMissionScratch } from '../../../agent-mission/mission-scratch.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { writeSyntheticMissionLease } from '../worker/mission-env-lease.js';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'scratch-proof-'));
  roots.push(root);
  return root;
}
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });

for (const [agent, status] of [['codex', 'timeout'], ['claude', 'failed'], ['claude', 'completed']] as const) {
  test(`${agent} removes only its own scratch on ${status}`, async () => {
    const root = fixture();
    writeSyntheticMissionLease(root, agent);
    const store = createMissionOutStore(root);
    const record = store.create({ agent, cwd: root, prompt: 'work', outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out') });
    const sibling = registerMissionScratch(record.missionId, root);
    let path = '';
    const fakeSpawn = ((_cmd: string, _args: string[], { env }: { env: NodeJS.ProcessEnv }) => {
      path = env.TMPDIR!;
      if (basename(path).startsWith('eln-mission-scratch-' + process.pid + '-' + record.missionId + '-')) roots.push(path);
      const child = Object.assign(new EventEmitter(), { stdin: { async end() {
        mkdirSync(join(path, 'copy'));
        if (status === 'timeout') await store.finish(record.missionId, { status });
        if (status === 'completed') writeFileSync(record.outputPath, 'done');
        child.emit('close', status === 'completed' ? 0 : status === 'timeout' ? null : 1);
      } } });
      return child;
    }) as unknown as typeof spawn;
    await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn, { HOME: root, PATH: '/bin' }, {
      home: () => root, accounts: () => [], pace: () => ({}), hasLogin: () => false,
    }),
      { bodyOrder: first => [first], progress: () => null });
    expect(path).toContain(record.missionId);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(sibling.path)).toBe(true);
    expect(store.read(record.missionId)?.status).toBe(status);
  });
}

test('the readiness sweep files one HEAL host intake only for oversized stale orphan scratch', async () => {
  const root = fixture();
  const policy = { ...loadReadinessPolicy(), scratchMaxMiB: 1 };
  const host = crypto.randomUUID();
  const probe = missionScratchProbe(policy.scratchHours);
  const role = { hqVersion: '1.2.3', maxPatchLag: 0, mirrorMaxMainAgeS: 3600 };
  const sweep = () => sweepReadiness({ policy, role, done: null, now: () => new Date(), inboxRoot: root, writeRows: rows => rows.length,
    hosts: [{ host, tags: ['role:hand'], roles: [], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 1, note: null, source: 'ledger' }],
    ssh: async (_, script) => {
      expect(script).toContain(probe);
      const scratch = execFileSync('sh', ['-c', probe.replace('"/tmp"', 'process.cwd()')], { cwd: root, encoding: 'utf8' });
      // This port answers the full readiness probe, including healthy hand capabilities.
      // Missing fields create unrelated capability-gap incidents before scratch is judged.
      const now = Date.now();
      const stdout = scratch + Object.entries({
        epoch: String(now / 1000), tailnet: 'ok', bun: 'synthetic', node: `v${policy.nodeMinMajor}.0.0`,
        git: 'synthetic', repo: root, modules: root, native: 'ok',
        disk_free_kb: '209715200', mem_total_kb: '33554432',
        work_tree: 'true', git_name: 'Synthetic', git_email: 'synthetic@example.invalid', gh: 'synthetic', codex: 'synthetic',
        remote_peer: 'ok', data_disk: 'ok', brain_login: 'ok', eln_version: role.hqVersion!,
        origin_url: 'https://example.invalid/repo.git', root_free_kb: '209715200',
        tailnet_name: 'ok', unheld: 'ok', gate_role: 'ok', gate_mirror: 'ok',
        gate_mirror_main: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', gate_mirror_main_epoch: '1000', gate_mirror_now: '1001', pty_spawn: 'ok',
      }).map(([key, value]) => `${key}=${value}`).join('\n');
      return { status: 0, stdout, stderr: '', startMs: now, endMs: now };
    } });
  const old = new Date(Date.now() - (policy.scratchHours + 1) * 3600000);
  const live = registerMissionScratch(crypto.randomUUID(), root);
  writeFileSync(join(live.path, 'copy'), Buffer.alloc(2 ** 21, 1));
  utimesSync(live.path, old, old);
  const orphan = registerMissionScratch(crypto.randomUUID(), root);
  const path = join(root, basename(orphan.path).replace(`-${process.pid}-`, '-2147483647-'));
  renameSync(orphan.path, path);
  utimesSync(path, old, old);
  await sweep();
  writeFileSync(join(path, 'copy'), Buffer.alloc(2 ** 21, 1));
  await sweep();
  expect(failures(root)).toHaveLength(0);
  utimesSync(path, old, old);
  expect((await sweep()).results[0]?.staleMissionScratchKiB).toBeGreaterThan(1024);
  await sweep();
  expect(failures(root)).toMatchObject([{ kind: 'host', ref: host, by: 'HEAL', count: 2 }]);
  expect(existsSync(path)).toBe(true);
});
