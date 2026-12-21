// Synthetic SSH and registry events at the production sweep and admission doors.
// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited fd) is N/A.
import { expect, test } from 'bun:test';
import { tailnet } from '../../../res-graphs/machine-live.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checklist } from '../../../kit/host-readiness/checklist.js';
import { parseReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, readinessBlocks, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { spotFact } from '../ops/host-readiness-sandbox.js';

const text = readFileSync(readinessContractPath(), 'utf8');
const contract = parseReadinessContract(text).contract!;
const policy = loadReadinessPolicy();
test('the manual is exactly the generated section and kind selection is strict', () => {
  const manual = readFileSync(resolve(import.meta.dir, '../../../../docs/manual/MANUAL-local-fleet-node-setup-2026-09-25.md'), 'utf8');
  expect(manual.split('<!-- readiness:start -->\n')[1]?.split('\n<!-- readiness:end -->')[0]).toBe(checklist(undefined, true));
  expect(checklist('spot-vm')).toContain('lifecycleBlocks');
  expect(checklist('spot-vm')).not.toContain('fixed-vm');
  expect(() => checklist('unknown')).toThrow();
});

const good = {
  epoch: '1', tailnet: 'ok', git: 'git', node: 'v' + policy.nodeMinMajor + '.0', bun: '1', repo: '/r', native: 'ok',
  disk_free_kb: '209715200', mem_total_kb: '67108864', root_free_kb: String(policy.minFreeGb * 1048576),
  data_disk: 'ok', tailnet_name: 'ok', gate_runtime: 'ok', gate_mirror: 'ok', pty_spawn: 'ok', remote_peer: 'ok',
  work_tree: 'true', git_name: 'sim', git_email: 'sim@example.invalid', gh: 'ok', codex: 'ok', brain_login: 'ok',
  gh_auth: 'ok', pod_host: 'ok', docker_bytes: String(contract.podMinGb! * 1073741824), brain_auth: 'ok', desktop: 'ok',
};
async function scene(lane: string, fault = '', active = contract) {
  const h = spotFact('synthetic', { health: fault === 'unheld' ? 'reserved' : 'healthy',
    tags: fault === 'impl_role' ? ['role:gate'] : fault === 'gate_role' ? ['role:hand'] : undefined });
  const stdout = Object.entries(good).map(([key, value]) => key + '=' + (fault === key ? '' : value)).join('\n');
  const rows: ReadinessRow[] = [];
  await sweepReadiness({ policy, done: null, hosts: [h], now: () => new Date(1000),
    ssh: async () => ({ status: 0, stdout, stderr: '', startMs: 1000, endMs: 1000 }),
    writeRows: batch => rows.push(batch[0]!.row) });
  expect(rows).toHaveLength(1);
  return readinessBlocks({ ...h, readiness: rows[0] }, lane, policy, null, active, 1000);
}
for (const [lane, id, fault = id] of [
  ['pregate', 'root_disk', 'root_free_kb'], ['pregate', 'data_disk'], ['pregate', 'unheld'], ['pregate', 'tailnet_name'],
  ['pregate', 'gate_mirror'], ['pregate', 'gate_role'], ['tsc', 'pty_spawn'], ['ta-launch', 'impl_role'],
  ['ta-launch', 'worker_identity', 'remote_peer'], ['ta-launch', 'git_identity', 'git_name'],
  ['review', 'gh_auth'], ['brain-account', 'brain_login'], ['harness-pod', 'pod_capacity', 'docker_bytes'],
  ['harness-pod', 'pod_capacity', 'pod_host'], ['relay', 'relay_status', 'brain_auth'], ['desktop-real-device', 'desktop'],
] as const) test(`${lane}: ${fault} holds until repaired`, async () => {
  expect(await scene(lane, fault)).toContain(id);
  expect(await scene(lane)).toBeNull();
});
test('mutation: dropping the mirror requirement admits the same broken gate', async () => {
  const mutant = parseReadinessContract(text.replace('gate_role, gate_mirror,', 'gate_role,')).contract!;
  expect(await scene('pregate', 'gate_mirror', mutant)).toBeNull();
});
test('retirement must release the name even if the original device ID disappeared', async () => {
  const old = { id: 'old', hostname: 'worker', name: 'worker.invalid', addresses: [] };
  let devices = [{ ...old, id: 'duplicate' }];
  const net = await tailnet('synthetic', Object.assign(async () => Response.json({ devices }), { preconnect: fetch.preconnect }));
  await expect(net.remove(old)).rejects.toThrow('tailnet name');
  devices = [];
  await net.remove(old);
});
test('a rejecting receive hook holds the gate, then the probe pushes and cleans up', () => {
  const home = mkdtempSync('/tmp/readiness-mirror-');
  try {
    const script = resourceProbes.find(s => s.includes('echo gate_mirror=ok'))!;
    const run = (body: string) => Bun.spawnSync(['sh', '-ec', body], { cwd: home, env: { ...process.env, HOME: home } });
    const probe = 'R=$HOME\n' + script;
    const hook = 'mirror/elanous-agent.git/hooks/pre-receive';
    expect(run(`git init -q && git init -q --bare mirror/elanous-agent.git && printf "#!/bin/sh\\nexit 1\\n" >${hook} && chmod +x ${hook}`).exitCode).toBe(0);
    expect(run(probe).stdout.toString()).not.toContain('gate_mirror=ok');
    expect(run(`chmod -x ${hook}\n${probe}`).stdout.toString()).toContain('gate_mirror=ok');
    expect(run('git -C mirror/elanous-agent.git for-each-ref').stdout.toString()).toBe('');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
