// DISK-FULL-HOST-LEFT-OUT — 12-22 19:22: the fleet's largest worker kept its batches on a disk of their own. That disk was full (0 of 295 GB),
// the host fact said 70 GB free (the home disk), placement chose it, the launches died with ENOSPC and the host was held after the fact.
// Real: probeHost, gatePlacement, the room tick and the hand workspace cleaner. Stand-ins: disks, ssh and two hosts.
// The detached host device executes the cleaner synchronously and returns its previous receipt on the next call.
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeHost } from '../../../guardian-agent/hosts.js';
import { loadRoomPolicy, roomTick } from '../../../guardian/host-room.js';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { loadHandWtAgePolicy } from '../../../kit/reap/hand-wt-age.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { localDiskFreeMb } from '../../../kit/resource-facts/capacity.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const GB = 1024;   // not-policy: unit conversion (MiB)
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DISK-FULL-HOST-LEFT-OUT-PROOF',
  title: 'A host whose work disk is full is left out before a launch, not after it fails',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'disk-full-')), home = join(root, 'home'), bin = join(root, 'bin');
    mkdirSync(home); mkdirSync(bin);
    const df = join(bin, 'df');
    // `df` says the disk a path really lies on: `data` is a disk of its own, and `fleet-work` may be a folder or a link into it.
    writeFileSync(df, `#!/bin/sh
real=$(cd "$2" 2>/dev/null && pwd -P) || exit 1
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
case "$real" in
  */data*) [ "$WORK_KB" != unread ] || exit 1; echo "/dev/b ${295 * 1024 * 1024} 1 $WORK_KB 1% /data";;
  *) echo "/dev/a 1 1 $HOME_KB 1% /";;
esac
`); chmodSync(df, 0o755);   // not-policy: file mode
    const data = join(root, 'data'), work = join(home, 'fleet-work'); mkdirSync(join(data, 'fleet-work'), { recursive: true });
    const kb = (gb: number) => String(gb * GB * GB);
    const probe = (homeGb: number, workGb: number | null | 'unread') => probeHost('worker-a', { tailnetPresence: () => 'online', ssh: ((_: string, argv: string[]) =>
      spawnSync('sh', ['-c', argv.at(-1)!], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, HOME_KB: kb(homeGb), ...(workGb === null ? {} : { WORK_KB: workGb === 'unread' ? workGb : kb(workGb) }) } })) as unknown as typeof spawnSync }).diskFreeMb;
    // E2 no work folder: the home disk alone
    equal(probe(70, null), 70 * GB);   // not-policy: fixture
    symlinkSync(join(data, 'fleet-work'), work);   // from here on the work folder is a link to the other disk
    // C1 the home disk has room and the disk the link points at is full: the fact is the full one
    equal(probe(70, 0), 0);   // not-policy: the 12-22 numbers
    // E1 the home disk is fuller: placement capacity is still the work disk; root has its own safeguard.
    equal(probe(5, 200), 200 * GB);   // not-policy: fixture
    // E5 the work folder is there and its disk cannot be read: the answer is unknown, not the 70 GB of the home disk
    equal(probe(70, 'unread'), null);   // not-policy: fixture
    const local = (dir: string) => localDiskFreeMb(dir, p => { if (p.endsWith('/fleet-work')) throw Error('unreadable'); return 70 * GB; });   // not-policy: fixture
    deepStrictEqual([local(home), local(root), localDiskFreeMb(home, p => p === work ? 0 : 70 * GB)], [null, 70 * GB, 0]);   // not-policy: root holds no work folder

    // C2 placement leaves it out, and it does not use up the one fixed place either
    const now = Date.now(), at = new Date(now).toISOString();
    const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0, passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror', 'gh', 'gh_auth', 'mission_launch', 'impl_role',
      'worker_identity', 'root_disk', 'root_scratch', 'data_disk', 'repo_fresh', 'relay_status', 'brain_login', 'pty_spawn', 'unheld', 'tailnet_name'] };
    const host = (name: string, diskFreeMb: number | null, load1: number): HostFact => ({ host: name, roles: ['hand'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 0, ncpu: 16, load1,
      loadAt: at, memAvailGb: 100, diskFreeMb, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null), tags: ['role:hand', 'billing:on-demand'] });
    const room = () => ({ diskGb: loadReadinessPolicy().minFreeGb, folder: loadReadinessContract().placement!.actions['fleet-goal']!.body_disk_gib!.subagent! });
    const place = (facts: HostFact[], body?: 'subagent') => {
      const skipped: Record<string, string>[] = [];
      const order = gatePlacement(now, { event: row => { if (row.ev === 'placement') skipped.push(row.skipped as Record<string, string>); } }, root, { facts, evidence: facts, slots: null })(
        { purpose: 'ta-launch', kind: 'fleet-batch', key: 'sim', action: 'fleet-goal', ...(body ? { body } : {}), candidates: facts.map(f => ({ host: f.host })) });
      ctx.recorder.event('place', { order, skipped }); return { order, skipped: skipped.at(-1) ?? {} };
    };
    const full = place([host('worker-a', 0, 1), host('worker-b', 90 * GB, 4)]);   // not-policy: fixture
    deepStrictEqual(full.order, ['worker-b']);
    ok('worker-a' in full.skipped);
    // E3 alone, its refusal names the disk
    equal(place([host('worker-a', 0, 1)]).skipped['worker-a'], 'below disk floor');
    // E6 the idle one is above the floor without room for one more work folder, or its disk is unread: the next fixed server gets the place
    const { diskGb, folder } = room();
    for (const free of [(diskGb + folder / 2) * GB, null])   // not-policy: half a folder
      deepStrictEqual(place([host('worker-a', free, 1), host('worker-b', 90 * GB, 4)], 'subagent').order, ['worker-b']);   // not-policy: fixture
    // E4 the disk was emptied: the idle machine is first again
    deepStrictEqual(place([host('worker-a', 200 * GB, 1), host('worker-b', 90 * GB, 4)]).order, ['worker-a']);   // not-policy: fixture

    // One continuous walk: the synthetic disk's free space changes only when the real cleaner
    // removes its finished folder. No cleanup receipt or room row is written by the scene.
    const diskHome = join(root, 'cleaner-home'), hands = join(diskHome, 'hands');
    const batch = join(diskHome, 'fleet-work', 'fc-finished');
    mkdirSync(hands, { recursive: true }); mkdirSync(batch, { recursive: true });
    writeFileSync(join(batch, 'goals.json'), '{}'); writeFileSync(join(batch, 'batch.rc'), '0');
    const diskFree = () => existsSync(batch) ? 0 : 55 * GB;
    const paid = { ...host('worker-a', probe(70, 0)!, 1), state: 'active' as const };
    const backup = host('worker-b', 90 * GB, 4);
    deepStrictEqual(place([paid, backup], 'subagent').order, ['worker-b']);
    const cleanRoot = join(root, 'heal');
    const commands: string[] = [];
    // The shipped default is off: the synthetic operator explicitly authorizes this host.
    const policy = { ...loadRoomPolicy(), clean: 1 as const, clean_host: '', test_folders_host: '' };
    let clock = Date.now() + 60_000;
    const wtPolicy = loadHandWtAgePolicy();
    const runCleaner = async (below: string) => {
      let output = ''; const oldWrite = process.stdout.write;
      process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
      try {
        await handWorktreeAgeGc({ json: true, apply: true, allowedBy: 'host-room.yaml#clean=1', hqHost: 'sim-hq', fleetBelowGb: below }, {
          home: diskHome, root: hands, host: 'worker-a',
          deps: { now: () => new Date(clock), freeMb: diskFree, device: () => 1, busyPaths: () => [], git: () => ({ status: 1, stdout: '' }),
            removeDir: path => { rmSync(path, { recursive: true, force: true }); return true; } },
          source: { openHeads: () => new Set(), cwds: () => [] }, removedCwd: { ps: () => '' },
        });
      } finally { process.stdout.write = oldWrite; }
      return JSON.parse(output);
    };
    let last: unknown = null;
    const tick = () => roomTick(cleanRoot, { hosts: [paid], ledger: join(root, 'ledger.jsonl'), now: () => new Date(clock), policy, hqHost: 'sim-hq',
      ssh: async (_host, script) => {
        commands.push(script);
        if (!script.includes('workspace gc')) {
          const kbFree = diskFree() * GB;
          return { status: 0, stdout: `FREE ${kbFree}\nTOTAL ${295 * GB * GB}\nAVAIL ${100 * GB * GB}\nRAM ${128 * GB * GB}\nSWAP 0\n`, stderr: '', startMs: 0, endMs: 0 };
        }
        ok(script.includes('--last --detach --allowed-by host-room.yaml#clean=1'));
        const below = /--fleet-below-gb (\d+)/u.exec(script)?.[1]; ok(below);
        const answer = { schema: 'hand-wt-age-answer/1', last };
        last = await runCleaner(below);
        return { status: 0, stdout: JSON.stringify(answer), stderr: '', startMs: 0, endMs: 0 };
      } });
    await tick(); // first detached pass lists the folder
    equal(existsSync(batch), true);
    clock += (wtPolicy.listedForMin + 1) * 60_000;
    await tick(); // next pass removes it
    equal(existsSync(batch), false);
    // 55 GB clears the launch floor but remains below the cleanup release line.
    // The following detached answer therefore harvests the actual preceding receipt.
    clock += 60_000;
    await tick();
    equal(commands.filter(s => s.includes('workspace gc')).length, 3);
    equal(existsSync(batch), false);
    const row = JSON.parse(readFileSync(join(cleanRoot, 'loop-agents/heal/room.json'), 'utf8')).hosts['worker-a'];
    deepStrictEqual([row.reading.freeGb, row.reading.totalGb, row.pass.removed, row.pass.freedGb], [55, 295, [batch], 55]);
    const reread = probe(70, diskFree() / GB);
    equal(reread, 55 * GB);
    deepStrictEqual(place([host('worker-a', reread!, 1), backup], 'subagent').order, ['worker-a']);
    ctx.recorder.event('cleanup', { row: row.pass, freeAfterMb: reread });
    return { ok: true };
  },
}];
