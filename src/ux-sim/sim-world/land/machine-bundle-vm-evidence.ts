import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { measureWindows, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { prlVmLock } from '../../../land-graph/win-scenario-prlctl-transport.js';

// Production planner and runner, local Git fixture, and a fake carrier whose lock script really executes.
export async function exerciseBundleVm(root: string) {
  const repo = join(root, 'vm-repo'), carrierHome = join(root, 'vm-carrier');
  mkdirSync(repo, { recursive: true }); mkdirSync(carrierHome, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const put = (file: string, content: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), content); };
  git('init', '-q'); put('src/ux-sim/simkit/run.ts', 'export {}'); git('add', '.'); git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const file = 'src/platform/win-device.ts';
  put(file, 'export const device = true;'); put('src/platform/win-device.test.ts', 'test');
  git('add', '.'); git('commit', '-qm', 'device');
  const head = git('rev-parse', 'HEAD'), p = runnerPolicy();
  const vm = 'win11-sim', carrier = 'carrier-win-sim', snapshot = 'eln-base-sim';
  const uuid = '{AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE}', snapId = '{11111111-1111-1111-1111-111111111111}';
  let clock = Date.parse('2026-12-23T01:00:00Z'), switches = 0, preparing = 0, restoring = 0, failedStart = false;
  const prl: NonNullable<Parameters<typeof measureWindows>[0]['prl']> = () => args => {
    if (args[0] === 'list') return { status: 0, stdout: `ID: ${uuid}\nName: ${vm}\n` };
    if (args[0] === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ [snapId]: { name: snapshot } }) };
    if (args[0] === 'snapshot-switch') { switches++; if (failedStart) { restoring++; failedStart = false; } else preparing++; return { status: 0, stdout: '' }; }
    if (args[0] === 'status') return { status: 0, stdout: `ID: ${uuid} suspended` };
    if (args[0] === 'resume' || args[0] === 'start') { failedStart = true; return { status: 1, stdout: '' }; }
    return { status: 0, stdout: '' };
  };
  const sh = (cmd: string) => {
    const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', HOME: carrierHome } });
    return { status: r.status, stdout: r.stdout ?? '' };
  };
  const remote: NonNullable<Parameters<typeof measureWindows>[0]['remote']> = (cmd, argv) =>
    cmd === 'ssh' && argv.length === 4 ? sh(argv[3]!) : { status: 0, stdout: '' };
  const options = { root, repo, now: () => clock, remote, prl, open: () => [],
    store: { inspect: () => 'missing', decide: () => 'missing' },
    hosts: () => [{ host: carrier, tags: [p.host_tag, 'role:' + p.host_role, `${p.prl.vm_tag}:${vm}`, `${p.prl.snapshot_tag}:${snapshot}`], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const }],
  } as unknown as Parameters<typeof measureWindows>[0];
  const items = [201, 202, 203].map(number => ({ key: `windows/${number}/${head}`, topic: 'windows', number, head, title: 'native', files: [file] }));
  const held = prlVmLock({ vm }, { run: prl(carrier), sh, dir: p.prl.lock_dir, ttlSec: p.prl.lock_ttl_sec });
  assert('unlock' in held);
  try {
    // A later no-test item would be journalled if busy did not stop the item loop.
    assert.deepEqual(await measureWindows(options, [items[0]!, { ...items[1]!, files: [] }]), {});
    assert.deepEqual([existsSync(runnerJournal(root)), switches], [false, 0]);
  } finally { held.unlock(); }
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(await measureWindows(options, items), {});
    clock += p.backoff_sec * 1000;
  }
  const rows = readFileSync(runnerJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(items.map(item => rows.filter(r => r.pr === item.number).map(r => [r.attempt, r.reason])), [
    [[1, 'prl-resume'], [2, 'prl-resume'], [3, 'prl-resume']],
    [[1, 'prl-resume'], [2, 'prl-resume'], [3, 'prl-resume']],
    [[1, 'prl-resume'], [2, 'prl-resume'], [3, 'prl-resume']],
  ]);
  // Each unsuccessful start switches once before and once to restore: 3 items × 3 attempts × 2.
  assert.deepEqual([preparing, restoring, switches], [9, 9, 18]);
}
