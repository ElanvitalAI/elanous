import { probeHost as guardianProbeHost, writeHostFacts } from '../../../guardian-agent/hosts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import assert from 'node:assert/strict';
import { deepStrictEqual, equal } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { collectHostReadinessTick } from '../../../resource-ledger/host-readiness-collector.js';
import type { HostReadinessHeartbeat } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';
import { probeHost } from '../../../kit/resource-facts/host-probe.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { fleetRoomReader, fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge, type HandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import { parseRoom, roomStage, roomTick } from '../../../guardian/host-room.js';
import { loadRoomPolicy } from '../../../guardian/host-room-table.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe } from '../../../kit/host-readiness/index.js';
import { localDiskFreeMb } from '../../../kit/resource-facts/capacity.js';
import { batchHostFromFact, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { liveWorkNextDisk } from '../../../kit/work-pull/host-disk.js';
import { handRoot, liveHandWorkspaceDeps, shortHost } from '../../../kit/hand-workspace/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { liveDeps, runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as deliveredContract } from './room-reads-the-work-disk-baseline.js';
import { goal, world as fleetWorld } from '../fleet/fleet-place-in-two-minutes.js';

const scene: SimWorldScenario = {
  id: 'ROOM-READS-THE-WORK-DISK',
  title: 'Placement capacity follows the work disk',
  async run(ctx) {
    const first = await (async (): Promise<SimWorldScenarioOutcome> => {
    const base = join(ctx.universeRoot, 'work-disk'), home = join(base, 'home'), data = join(base, 'data'), bin = join(base, 'bin');
    mkdirSync(home, { recursive: true }); mkdirSync(data, { recursive: true }); mkdirSync(bin, { recursive: true });
    mkdirSync(join(home, 'fleet-work'));
    const df = join(bin, 'df');
    writeFileSync(df, `#!/bin/sh\necho 'Filesystem 1024-blocks Used Available Capacity Mounted'\ncase "$2" in */fleet-work) echo 'work 300000000 1 191889408 1% /data';; *) echo 'root 300000000 1 53477376 1% /';; esac\n`);
    chmodSync(df, 0o755);
    const measured = probeHost('sim-disk-worker', { tailnetPresence: () => 'online', ssh: ((_: string, argv: string[]) =>
      spawnSync('sh', ['-c', argv.at(-1)!], { env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } })) as unknown as typeof spawnSync });
    // Follow the measured number through the resource registry, the real placement gate and the conductor's actual placement tick.
    // Only external host facts and the remote launch are simulated; the conductor itself writes its batch ledger.
    const now = new Date();
    const at = new Date(now.getTime() - 1000).toISOString();
    const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
      passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror', 'gh', 'gh_auth', 'mission_launch', 'impl_role',
        'worker_identity', 'root_disk', 'root_scratch', 'data_disk', 'repo_fresh', 'relay_status', 'brain_login', 'pty_spawn', 'unheld', 'tailnet_name'] };
    const factWorld = resolveFacts({ actors: [{ id: 'host:sim-disk-worker', kind: 'host', host: 'sim-disk-worker', declaredState: 'on', state: 'active', reason: null,
      meta: { health: 'healthy', factsAt: at, load1: 0, ncpu: 16, memAvailGb: 100, diskFreeMb: measured.diskFreeMb, readiness } }],
      policy: { hosts: { 'sim-disk-worker': { roles: ['hand'], health: 'healthy', paid: false, paidApproved: true } } }, now });
    const fact = factWorld.hosts.find(f => f.host === 'sim-disk-worker')!;
    const dir = join(base, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const proof = { kind: 'sim' as const, ref: 'supervisors/ROOM-READS-THE-WORK-DISK', status: 'new' as const };
    const goal: GoalRow = { id: 'A', version: '0.4.28', kind: 'implement', world: 'fleet', priority: 'P0', title: 'Disk placement', done: '',
      route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [],
      files: ['src/kit/resource-facts/capacity.ts', 'src/kit/resource-facts/capacity.test.ts'],
      goal: contractDocumentBlock({ contract: 'goal-contract@1', goal: 'A', core: [{ id: 'C1', claim: 'Work disk', security4: 'none', proof }], edges: [], universe: [], sim: { device: 'supervisors', status: 'exists' } }) };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { A: goal }, batches: {}, pregates: {} }));
    const place = gatePlacement(+now, undefined, base, { facts: [fact], evidence: [fact], slots: null });
    let launched = '';
    const ports: Partial<ConductorPorts> = {
      hosts: (purpose, request) => request ? place({ ...request, purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', body: request.body ?? 'child-harness' }) : ['sim-disk-worker'],
      batchHost: () => batchHostFromFact(fact), accountPin: () => ({ account: null, why: 'sim' }),
      launch: (host) => { launched = host; return { ok: true, detail: 'synthetic worker accepted' }; },
      readBatch: () => '',
    };
    const conductor: ConductorDeps = { dir, now, runId: 'disk-placement', policy: loadFleetConductorPolicy(), ports: ports as ConductorPorts };
    nodePlace(conductor);
    const batches = Object.values(readLedger(conductor).batches);
    equal(launched, 'sim-disk-worker', `conductor must launch on work disk host: ${JSON.stringify(readLedger(conductor).goals.A)}`);
    equal(batches[0]?.host, 'sim-disk-worker', 'actual batch ledger records the selected host');
    equal(fact.diskFreeMb, 187392, 'resource facts preserve 183 GiB on the work disk');

    const p = loadHandWtAgePolicy(), hands = join(home, 'hands'), cache = join(home, p.pressure.caches[0]!.slice(2));
    const batch = join(home, 'fleet-work', 'fc-complete');
    mkdirSync(hands, { recursive: true }); mkdirSync(cache, { recursive: true }); mkdirSync(batch, { recursive: true });
    writeFileSync(join(cache, 'rebuildable'), 'cache');
    for (const file of ['goals.json', 'batch.rc']) writeFileSync(join(batch, file), '{}');
    const old = new Date('2020-01-01T00:00:00Z');
    for (const file of ['goals.json', 'batch.rc']) utimesSync(join(batch, file), old, old);
    utimesSync(batch, old, old);
    const device = (path: string) => path === data || path.startsWith(data + '/') || path === join(home, 'fleet-work') || path.startsWith(join(home, 'fleet-work') + '/') ? 2 : 1;
    const deps = { ...liveHandWtAgeDeps, now: () => new Date('2026-12-25T00:00:00Z'), device,
      freeMb: (path: string) => device(path) === 2 ? 187392 : 10240,
      busyPaths: () => [], git: () => ({ status: 1, stdout: '' }),
      removeDir: (path: string) => { rmSync(path, { recursive: true, force: true }); return true; } };
    const input = { root: hands, homeDir: home, stateRoot: base, policy: p, apply: true };
    const result = runHandWtAge(input, deps);
    equal(result.mode, 'pressure');
    deepStrictEqual(result.caches, [cache], 'clean root cache');
    equal(existsSync(cache), false, 'root cache actually removed');
    equal(existsSync(batch), true, 'roomy work disk untouched');
    const again = runHandWtAge(input, deps);
    deepStrictEqual(again.caches, []);
    ctx.recorder.event('work-and-root', { workMb: measured.diskFreeMb, rootMb: 10240, rootCleaned: true });
    return { ok: true };
    })();
    if (!first.ok) return first;
    {
      const home = join(ctx.universeRoot, 'home');
      mkdirSync(join(home, 'fleet-work'), { recursive: true });
      const measured = localDiskFreeMb(home, path => path === home ? 51 * 1024 : 183 * 1024);
      if (measured !== 187392) return { ok: false, diff: `work disk: expected 187392 MiB, got ${measured}` };
      const bin = join(ctx.universeRoot, 'bin'); mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'df'), `#!/bin/sh\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n'\ncase "$2" in /) echo 'root 209715200 156237824 53477376 75% /';; *) echo 'work 419430400 415236096 4194304 99% /work';; esac\n`, { mode: 0o755 });
      const command = resourceProbes.find(p => p.includes('root_free_kb='));
      if (!command) return { ok: false, diff: 'root probe missing' };
      const result = spawnSync('sh', ['-c', command], { env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
      const parsed = parseProbe(result.stdout);
      if (result.status !== 0 || parsed.root_free_kb !== '53477376') return { ok: false, diff: `root disk: expected 53477376 KiB, got ${parsed.root_free_kb}` };
      const policy = loadReadinessPolicy();
      const required = new Set([...policy.required, 'root_disk' as const]);
      const judge = (root: string) => judgeReadiness({ root_free_kb: root, disk_free_kb: '191889408' }, { ...policy, required }, 0);
      if (!judge(parsed.root_free_kb).checks.find(c => c.id === 'root_disk')?.ok || !judge('4194304').failed.includes('root_disk') || !judge('').failed.includes('root_disk') || !judge('4194304').checks.find(c => c.id === 'disk')?.ok)
        return { ok: false, diff: 'root safety floor did not independently reject low or unknown root' };
    }
    // Run every check from the delivered scene unchanged in its own fake universe.
    const delivered = await deliveredContract[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'delivered-contract') });
    if (!delivered.ok) return { ok: false, diff: `delivered contract: ${delivered.diff}` };
    const at = Date.now();
    const state = join(ctx.universeRoot, 'work-pull-state');
    const localHost = shortHost();
    recordWorldEvents([{ event: 'world-actor', at: new Date(at).toISOString(), by: 'loop:guardian/macrophage', actor: {
      id: `host:${localHost}`, kind: 'host', mode: 'owner', host: localHost, registered: true, meta: { diskGc: { freeMbNow: 123456 } },
    } }], join(state, 'resource-ledger', 'events.jsonl'));
    const oldState = process.env.ELANOUS_STATE_DIR, oldRemote = process.env.ELANOUS_REMOTE_HOST;
    const deps = liveHandWorkspaceDeps as { freeMb: (path: string) => number | null };
    const oldFree = deps.freeMb;
    try {
      process.env.ELANOUS_STATE_DIR = state; delete process.env.ELANOUS_REMOTE_HOST;
      let asked = ''; let free: number | null = 12000;
      deps.freeMb = path => { asked = path; return free; };
      if (liveWorkNextDisk(at).freeMb !== 12000 || asked !== handRoot()) return { ok: false, diff: `work pull read ${asked} rather than the hand work disk` };
      free = 180000;
      if (liveWorkNextDisk(at).freeMb !== 180000) return { ok: false, diff: 'work pull did not read the available work disk' };
      free = null;
      if (liveWorkNextDisk(at).freeMb !== null) return { ok: false, diff: 'unread local disk fell back to the ledger' };
    } finally {
      deps.freeMb = oldFree;
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldRemote === undefined) delete process.env.ELANOUS_REMOTE_HOST; else process.env.ELANOUS_REMOTE_HOST = oldRemote;
    }
    {
    const dir = join(ctx.universeRoot, 'df-device'); mkdirSync(dir, { recursive: true });
    mkdirSync(join(dir, 'fleet-work'));
    writeFileSync(join(dir, 'df'), `#!/bin/sh\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n'\ncase "$2" in /) echo 'root 104857600 51380224 53477376 49% /';; */fleet-work) [ "$WORK_KB" != unread ] || exit 1; echo "work 209715200 17825792 \${WORK_KB:-191889408} 9% /work";; *) echo 'home 104857600 26214400 78643200 25% /home';; esac\n`, { mode: 0o755 });
    const rows: HostReadinessHeartbeat[] = [];
    const result = await collectHostReadinessTick({ hosts: () => [{ name: 'worker', host: 'worker' }], events: () => [], now: () => new Date('2026-12-24T00:10:00Z'), record: row => rows.push(row),
      run: (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH ?? ''}` } }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; } });
    assert.deepEqual(result.unmeasured, []);
    assert.equal(rows[0]?.sample?.rootDiskFreeGb, 51, 'root safeguard measures root, not HOME');
    const probe = (workKb: string) => probeHost('sim-worker', { tailnetPresence: () => 'online', ssh: ((_cmd: string, argv: string[]) => spawnSync('sh', ['-c', argv.at(-1)!], { env: { ...process.env, HOME: dir, WORK_KB: workKb, PATH: `${dir}:${process.env.PATH ?? ''}` } })) as typeof spawnSync });
    const measured = probe('191889408');
    assert.equal(measured.diskFreeMb, 183 * 1024, 'placement probe measures work disk rather than home');
    assert.equal(probe('0').diskFreeMb, 0, 'full work disk is not replaced by home space');
    assert.equal(probe('unread').diskFreeMb, null, 'unread work disk is unknown');
    const now = Date.now(), at = new Date(now).toISOString();
    const readiness = { verdict: 'ready' as const, at, failed: [], passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror', 'gh', 'gh_auth', 'mission_launch', 'impl_role', 'worker_identity', 'root_disk', 'root_scratch', 'data_disk', 'repo_fresh', 'relay_status', 'brain_login', 'pty_spawn', 'unheld', 'tailnet_name'] };
    const fact: HostFact = { host: 'sim-worker', roles: ['hand'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 0, ncpu: 16, load1: 1, loadAt: at, memAvailGb: 100, diskFreeMb: measured.diskFreeMb, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null), tags: ['role:hand', 'billing:on-demand'] };
    const room = fleetRoomReader(now, ctx.universeRoot, { facts: [fact], evidence: [fact], slots: null })('sim-worker', 0, 'subagent');
    assert.ok(room.left > 0, 'batch placement admits the work disk with space');
    const fullFact = { ...fact, diskFreeMb: probe('0').diskFreeMb };
    const fullRoom = fleetRoomReader(now, ctx.universeRoot, { facts: [fullFact], evidence: [fullFact], slots: null })('sim-worker', 0, 'subagent');
    assert.equal(fullRoom.left, 0, 'batch placement refuses the full work disk even when home has space');
    const rootCache = join(dir, 'root-cache'), workCache = join(dir, 'fleet-work', 'work-cache');
    mkdirSync(rootCache); mkdirSync(workCache);
    const base = loadHandWtAgePolicy();
    const policy = { ...base, pressure: { ...base.pressure, caches: ['~/root-cache', '~/fleet-work/work-cache'] } };
    const clean = (rootMb: number | null, workMb: number | null, rootAtDelete: number | null | 'throw' = rootMb) => {
      mkdirSync(rootCache, { recursive: true }); mkdirSync(workCache, { recursive: true });
      const work = join(dir, 'fleet-work');
      const deps: HandWtAgeDeps = { now: () => new Date('2026-12-24T00:10:00Z'), freeMb: path => { if (path === rootCache) { if (rootAtDelete === 'throw') throw Error('disk read failed'); return rootAtDelete; } return path.startsWith(work) ? workMb : rootMb; }, device: path => path.startsWith(work) ? 2 : 1, busyPaths: () => [], git: () => ({ status: 1, stdout: '' }), removeDir: path => { rmSync(path, { recursive: true }); return true; } };
      return runHandWtAge({ root: dir, homeDir: dir, policy, apply: true }, deps);
    };
    assert.deepEqual(clean(1024, 200 * 1024).caches, [rootCache], 'cleanup targets root when work has space');
    assert.equal(existsSync(rootCache), false, 'root cache really removed');
    assert.equal(existsSync(workCache), true, 'work cache retained');
    assert.deepEqual(clean(200 * 1024, 1024).caches, [workCache], 'cleanup targets work when root has space');
    assert.equal(existsSync(rootCache), true, 'root cache retained');
    assert.equal(existsSync(workCache), false, 'work cache really removed');
    assert.deepEqual(clean(null, 1024).caches, [workCache], 'unknown root is not permission to delete');
    assert.deepEqual(clean(200 * 1024, 200 * 1024, 1024).caches, [rootCache], 'a separately mounted cache is checked even when roots have space');
    assert.deepEqual(clean(1024, 1024, 200 * 1024).caches, [workCache], 'recheck spares a disk that recovered before removal');
    assert.deepEqual(clean(1024, 1024, 'throw').caches, [workCache], 'a failed disk read does not block the other disk');
    assert.deepEqual([measured.diskFreeMb, room.left > 0, fullRoom.left, clean(1024, 204800).caches.map(path => relative(dir, path)), clean(204800, 1024).caches.map(path => relative(dir, path))], [187392, true, 0, ['root-cache'], ['fleet-work/work-cache']], 'placement uses the work disk and cleanup selects each low disk');
    const table = loadRoomPolicy();
    const scaled = { ...table, small_disk_share: 0.1, classes: { ...table.classes, fixed: { act_gb: 70, less_gb: 20, stop_gb: 10 } } };
    assert.equal(roomStage({ freeGb: 50, totalGb: 100, ramGb: 16, swapGb: 0, availGb: 8, leftovers: [], biggest: [], disks: [{ freeGb: 50, totalGb: 100 }, { freeGb: 60, totalGb: 1000 }] }, fact, scaled).stage, 'act', 'each disk uses its own size-dependent line');
    assert.equal(parseRoom('FREE 1\nTOTAL 2\nRAM 1\nSWAP 0\nAVAIL 1\nDISK BROKEN'), null, 'unread disk never becomes a healthy reading');
    let passes = 0;
    await roomTick(ctx.universeRoot, { hosts: [{ ...fact, state: 'active' }], ledger: join(dir, 'ledger.jsonl'), now: () => new Date('2026-12-24T00:10:00Z'), policy: { ...table, clean: 1, test_folders_host: '', small_disk_share: 0.8, classes: { ...table.classes, fixed: { act_gb: 70, less_gb: 20, stop_gb: 10 } } }, ssh: async (_host, script) => {
      const startMs = Date.now();
      if (script.includes('eln hand workspace gc')) { passes++; return { status: 0, stdout: '{"schema":"hand-wt-age-answer/1","last":null}', stderr: '', startMs, endMs: Date.now() }; }
      const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH ?? ''}` } });
      return { status: r.status, stdout: r.stdout ?? '', stderr: '', startMs, endMs: Date.now() };
    } });
    const roomState = JSON.parse(readFileSync(join(ctx.universeRoot, 'loop-agents/heal/room.json'), 'utf8'));
    assert.equal(roomState.hosts['sim-worker'].stage, 'act', 'guardian notices root below its line while work has space');
    assert.equal(passes, 1, 'guardian starts a cleanup pass for the low root disk');
    ctx.recorder.event('root-safeguard', { freeGb: rows[0]?.sample?.rootDiskFreeGb, workFreeMb: measured.diskFreeMb, room });
    }
    {
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(join(home, 'fleet-work'), { recursive: true });
    const measured = localDiskFreeMb(home, path => path === home ? 51 * 1024 : 183 * 1024);
    if (measured !== 187392) return { ok: false, diff: `work disk: expected 187392 MiB, got ${measured}` };
    const bin = join(ctx.universeRoot, 'bin'); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'df'), `#!/bin/sh\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n'\ncase "$2" in /) echo 'root 209715200 156237824 53477376 75% /';; *) echo 'work 419430400 415236096 4194304 99% /work';; esac\n`, { mode: 0o755 });
    const command = resourceProbes.find(p => p.includes('root_free_kb='));
    if (!command) return { ok: false, diff: 'root probe missing' };
    const result = spawnSync('sh', ['-c', command], { env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    const parsed = parseProbe(result.stdout);
    if (result.status !== 0 || parsed.root_free_kb !== '53477376') return { ok: false, diff: `root disk: expected 53477376 KiB, got ${parsed.root_free_kb}` };
    const policy = loadReadinessPolicy();
    const required = new Set([...policy.required, 'root_disk' as const]);
    const judge = (root: string) => judgeReadiness({ root_free_kb: root, disk_free_kb: '191889408' }, { ...policy, required }, 0);
    if (!judge(parsed.root_free_kb).checks.find(c => c.id === 'root_disk')?.ok || !judge('4194304').failed.includes('root_disk') || !judge('').failed.includes('root_disk') || !judge('4194304').checks.find(c => c.id === 'disk')?.ok)
      return { ok: false, diff: 'root safety floor did not independently reject low or unknown root' };
    }
    const host = `split-disk-${ctx.seed}`;
    const home = join(ctx.universeRoot, 'placement-home');
    mkdirSync(join(home, 'fleet-work'), { recursive: true });
    // Execute the real remote probe script with only the external machine and its disks faked.
    const ledger = join(ctx.universeRoot, 'admission', 'resource-ledger', 'events.jsonl');
    const priorLedger = process.env.RESOURCE_FACTS_LEDGER, priorState = process.env.ELANOUS_STATE_DIR;
    let placementVerified = false;
    let workKb = 191889408; // 183 GiB, versus 51 GiB on the root disk.
    const ssh = ((_command: string, argv: string[]) => {
      const setup = `sysctl() { if [ "$2" = hw.ncpu ]; then echo 64; else echo '{ 0 0 0 }'; fi; }\ncat() { return 1; }\nawk() { case "$*" in *meminfo*) echo 536870912;; *) command awk "$@";; esac; }\ndf() { case "$2" in */fleet-work) k=${workKb};; *) k=53477376;; esac; printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\nfixture 999999999 0 %s 1%% /\\n' "$k"; }\n`;
      return spawnSync('sh', ['-c', setup + argv[argv.length - 1]], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    }) as typeof spawnSync;
    try {
      process.env.RESOURCE_FACTS_LEDGER = ledger; process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'admission');
      const registered = writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'synthetic split disk', roles: ['hand'] }, { ledgerPath: ledger, now: new Date(at - 1000) });
      if (registered.result !== 'applied') return { ok: false, diff: `host registration: ${registered.result}` };
      const baseReadiness = missionFact(host, at, false).readiness!;
      const readiness = { ...baseReadiness, passed: [...(baseReadiness.passed ?? []), 'data_disk'] };
      if (liveWriteRows([{ host, row: readiness }], ledger, new Date(at)) !== 1) return { ok: false, diff: 'readiness not recorded' };
      const observe = (when: number) => {
        const probe = guardianProbeHost(host, { ssh, tailnetPresence: () => 'unknown' });
        writeHostFacts([probe], new Date(when), ledger);
        resetResourceFactsCache();
        const fact = resourceFacts({ now: new Date(when), fresh: true }).hosts.find(h => h.host === host);
        const room = fleetResourceRoom(host, 0, 'codex-mission', when, join(ctx.universeRoot, 'admission'), undefined, { event() {} });
        return { probe, fact, room };
      };
      const dispatch = async (name: string) => {
        const w = fleetWorld(join(ctx.universeRoot, 'admission'), name, { goals: [goal('DISK-GOAL', 'verified')], batches: [], hosts: [host] });
        const d = w.d(name);
        const live = liveDeps({ input: { vars: { stateRoot: join(ctx.universeRoot, 'admission') } } } as never);
        const rooms: Array<{ body: string | undefined; cap: number; why?: string }> = [];
        const resourceRoom: NonNullable<typeof live.ports.resourceRoom> = (...args) => { const r = live.ports.resourceRoom!(...args); rooms.push({ body: args[2], cap: r.cap, why: r.why }); return r; };
        const result = await runConductorNode('place', { ...d, now: new Date(), ports: { ...d.ports, resourceRoom } });
        return { launches: w.seen.launched, status: w.goals()['DISK-GOAL']?.status, result, rooms };
      };
      const high = observe(at + 1000);
      if (high.probe.diskFreeMb !== 187392 || high.fact?.diskFreeMb !== 187392 || high.room.cap !== 42)
        return { ok: false, diff: `live admission high disk: probe=${high.probe.diskFreeMb} ledger=${high.fact?.diskFreeMb} room=${JSON.stringify(high.room)}` };
      const highDispatch = await dispatch('high');
      if (highDispatch.launches.length !== 1 || highDispatch.status !== 'placed') return { ok: false, diff: `high disk dispatch: ${JSON.stringify(highDispatch)}` };
      workKb = 10485760; // 10 GiB on the work disk, root still has 51 GiB.
      const low = observe(at + 2000);
      if (low.probe.diskFreeMb !== 10240 || low.fact?.diskFreeMb !== 10240 || low.room.cap !== 0)
        return { ok: false, diff: `live admission low disk: probe=${low.probe.diskFreeMb} ledger=${low.fact?.diskFreeMb} room=${JSON.stringify(low.room)}` };
      const lowDispatch = await dispatch('low');
      if (lowDispatch.launches.length !== 0 || lowDispatch.status !== 'verified' || !lowDispatch.rooms.some(r => r.cap === 0 && r.why === 'below disk floor'))
        return { ok: false, diff: `low disk dispatch: ${JSON.stringify(lowDispatch)}` };
      if (highDispatch.result.outcome !== 'placed' || lowDispatch.result.outcome === 'placed') return { ok: false, diff: 'batch entry did not place only the host with work-disk room' };
      placementVerified = true;
    } finally {
      if (priorLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = priorLedger;
      if (priorState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorState;
      resetResourceFactsCache();
    }
    const measured = localDiskFreeMb(home, path => path === home ? 51 * 1024 : 183 * 1024);
    const fact = { ...missionFact(host, at, false), paid: false, ncpu: 64, memAvailGb: 512, diskFreeMb: measured };
    const room = fleetResourceRoom(host, 0, 'codex-mission', at, ctx.universeRoot,
      { facts: [fact], evidence: [fact], slots: null }, { event() {} });
    if (measured !== 187392) return { ok: false, diff: `work disk reading was ${measured}, expected 187392 MiB` };
    if (room.cap !== 42) return { ok: false, diff: `work disk placement capacity was ${room.cap}, expected 42` };

    // These are the real configured cache paths; only device measurements and deletion are faked.
    const rootCache = join(home, '.cache/elanous-tsc-dts');
    const workCache = join(home, '.bun/install/cache');
    const hands = join(home, 'hands');
    mkdirSync(hands, { recursive: true });
    for (const [rootFree, workFree, expected] of [[10000, 30000, 'root'], [30000, 10000, 'work']] as const) {
      mkdirSync(rootCache, { recursive: true }); mkdirSync(workCache, { recursive: true });
      const result = runHandWtAge({ root: hands, homeDir: home, stateRoot: join(home, 'state'), apply: true }, {
        ...liveHandWtAgeDeps, busyPaths: () => [],
        device: path => path.startsWith(workCache) ? 2 : 1,
        freeMb: path => path.startsWith(workCache) ? workFree : rootFree,
        removeDir: path => { rmSync(path, { recursive: true, force: true }); return true; },
      });
      const wanted = expected === 'root' ? rootCache : workCache;
      const kept = expected === 'root' ? workCache : rootCache;
      if (result.caches.length !== 1 || result.caches[0] !== wanted || existsSync(wanted) || !existsSync(kept)) {
        return { ok: false, diff: `configured cleanup expected ${expected} disk only; removed ${JSON.stringify(result.caches)}` };
      }
    }
    mkdirSync(rootCache, { recursive: true }); mkdirSync(workCache, { recursive: true });
    const unknown = runHandWtAge({ root: hands, homeDir: home, stateRoot: join(home, 'state'), apply: true }, {
      ...liveHandWtAgeDeps, busyPaths: () => [], device: path => path.startsWith(workCache) ? 2 : 1,
      freeMb: path => path.startsWith(workCache) ? null : 20480,
    });
    if (unknown.caches.length || !existsSync(rootCache) || !existsSync(workCache)) return { ok: false, diff: 'unknown or at-threshold disk was cleaned' };
    // Enter by the command handler, including its operational policy and list-before-delete safety.
    let cleanupDisksVerified = 0;
    for (const [rootFree, workFree, expected] of [[10000, 30000, 'root'], [30000, 10000, 'work']] as const) {
      const commandHome = join(ctx.universeRoot, `cli-${expected}`);
      const rootPath = join(commandHome, '.cache/elanous-tsc-dts'), workPath = join(commandHome, '.bun/install/cache');
      const handPath = join(commandHome, 'hands');
      mkdirSync(rootPath, { recursive: true }); mkdirSync(workPath, { recursive: true }); mkdirSync(handPath, { recursive: true });
      let clock = at;
      const fake = { ...liveHandWtAgeDeps, now: () => new Date(clock), busyPaths: () => [],
        device: (p: string) => p.startsWith(workPath) ? 2 : 1,
        freeMb: (p: string) => p.startsWith(workPath) ? workFree : rootFree,
        removeDir: (p: string) => { rmSync(p, { recursive: true, force: true }); return true; } };
      const say = async () => {
        const original = process.stdout.write; let text = '';
        process.stdout.write = ((s: string | Uint8Array) => { text += String(s); return true; }) as typeof process.stdout.write;
        try { await handWorktreeAgeGc({ json: true, apply: true, allowedBy: 'host-room.yaml#clean=1', hqHost: 'sim-hq' },
          { home: commandHome, root: handPath, host: 'sim-worker', deps: fake, source: { openHeads: () => new Set(), cwds: () => [] }, removedCwd: { processes: () => [] } as never }); }
        finally { process.stdout.write = original; }
        return JSON.parse(text) as { caches: string[] };
      };
      await say(); clock += (loadHandWtAgePolicy().listedForMin + 1) * 60_000;
      const receipt = await say();
      const wanted = expected === 'root' ? rootPath : workPath, kept = expected === 'root' ? workPath : rootPath;
      if (receipt.caches.length !== 1 || receipt.caches[0] !== wanted || existsSync(wanted) || !existsSync(kept))
        return { ok: false, diff: `cleanup CLI expected ${expected} disk only: ${JSON.stringify(receipt.caches)}` };
      cleanupDisksVerified++;
    }
    if (!placementVerified || cleanupDisksVerified !== 2) return { ok: false, diff: 'split-disk placement and cleanup were not both verified' };
    ctx.recorder.event('split-disk-placement', { measured, capacity: room.cap });
    return { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scene, {
  ...scene, id: 'GOAL-LAND-REPAIR-62671-PROOF',
}];
