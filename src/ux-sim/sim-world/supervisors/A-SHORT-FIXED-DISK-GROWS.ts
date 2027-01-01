// A-SHORT-FIXED-DISK-GROWS: the growth step alone. The real choice, step, ladder and cloud door; only the cloud, the guest and the room file are made up.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diskGrowStep, growRows } from '../../../guardian/disk-grow.js';
import { nextCommand, whatHelps } from '../../../guardian/host-room.js';
import { loadRoomPolicy, type RoomPolicy } from '../../../guardian/host-room-table.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { growHostDisk } from '../../../res-graphs/machine-live.js';
import { diskNext } from '../../../res-graphs/machine-lifecycle.js';
import { recoverMachines } from '../../../res-graphs/machine-recovery.js';
import type { SpotDeps } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000, START = Date.parse('2026-12-31T00:00:00.000Z'), iso = (min: number) => new Date(START + min * MIN).toISOString();
const fact = (host: string, over: Partial<HostFact> = {}): HostFact => ({ host, hq: false, paid: true, paidApproved: true, preemptible: false, roles: ['hand'], health: 'healthy', priority: 0, ncpu: 8, note: null,
  source: 'default', state: 'active', tags: ['cloud:aws'], ...over }) as HostFact;

/** A cloud with one root volume a server. Only looking at, changing and telling the guest are known here: any other call fails the scene. */
function cloud(sizes: Record<string, number>) {
  const calls: string[] = [], changed = new Set<string>(), guest = { ...sizes };
  const run = async (_bin: string, _service: string, step: string, ...args: string[]): Promise<string> => {
    const after = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] ?? '' : '', name = (after('--instance-ids') || after('--volume-ids') || after('--volume-id') || after('--filters').split('Values=')[1] || '').replace(/^(i|vol)-/u, '');
    if (step === 'describe-instances') return JSON.stringify({ Reservations: [{ Instances: [{ InstanceId: `i-${name}`, RootDeviceName: '/dev/xvda', BlockDeviceMappings: [{ DeviceName: '/dev/xvda', Ebs: { VolumeId: `vol-${name}` } }] }] }] });
    if (step === 'describe-volumes') return JSON.stringify({ Volumes: [{ VolumeId: `vol-${name}`, State: 'in-use', Size: sizes[name] }] });
    if (step === 'describe-volumes-modifications') return JSON.stringify({ VolumesModifications: changed.has(name) ? [{ ModificationState: 'optimizing' }] : [] });
    if (step === 'modify-volume') { calls.push(`${name} ${sizes[name]} to ${after('--size')}`); sizes[name] = Number(after('--size')); changed.add(name); return '{}'; }
    if (step === 'send-command') throw Error('no agent on this server');
    throw Error(`the cloud was asked to ${step}`);
  };
  const grow = (h: HostFact, next: (gb: number) => number | null) => growHostDisk(h, { provider: 'aws', instanceId: `i-${h.host}`, region: 'r' }, next, { run, inventory: async () => { throw Error('not asked'); } },
    async () => { const before = guest[h.host]!; guest[h.host] = sizes[h.host]!; return { status: 0, stdout: `guest_kb=${before}:${guest[h.host]}`, stderr: '' }; });
  return { calls, guest, grow };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-SHORT-FIXED-DISK-GROWS', title: 'A fixed server that stays short of disk grows by one step, by name only, and nothing else happens to it',
  async run(ctx) {
    const base = mkdtempSync(join(tmpdir(), 'disk-grows-scene-'));
    try {
      const root = join(base, 'state'); mkdirSync(join(root, 'loop-agents/heal'), { recursive: true });
      const policy = (over: Partial<RoomPolicy>): RoomPolicy => ({ ...loadRoomPolicy(root), grow_disk_host: '', grow_after_min: 90, ...over });
      const line = policy({}).classes.fixed, act = line.act_gb - 1, stop = line.stop_gb - 1;
      const aws = cloud({ one: 150, two: 250, spot: 150, own: 150, gone: 150 });
      const hosts = [fact('one'), fact('two'), fact('spot', { preemptible: true }), fact('own', { paid: false, tags: ['billing:owned'] }), fact('gone', { state: 'retired' })];
      const room = (min: number, free: Record<string, number>, since = 0, at = min) => writeFileSync(join(root, 'loop-agents/heal/room.json'), JSON.stringify({ at: iso(at), unmeasured: [],
        hosts: Object.fromEntries(Object.entries(free).map(([h, freeGb]) => [h, { stage: 'act', since: iso(since), reading: { freeGb } }])) }));
      const market = { hourlyUsd: (_: HostFact): number | undefined => 0.5, ladder: (gb: number) => diskNext(root, gb) };
      const step = (min: number, over: Partial<RoomPolicy>, dry = false) => diskGrowStep(root, { hosts: () => hosts, policy: policy(over), now: () => new Date(START + min * MIN), ...market, grow: aws.grow, dry });
      const both = { one: act, two: act };

      // C1 nobody is named: nothing grows. Named, but the clean-up still has its turn: nothing grows. Then one step, and only the named one
      room(100, both); await step(100, {});
      room(60, both); await step(60, { grow_disk_host: 'one' });
      assert.deepEqual(aws.calls, []);
      room(100, both);
      const look = await step(100, { grow_disk_host: 'one' }, true);
      assert.deepEqual([look, aws.calls, growRows(root).size], [{ outcome: 'ok', grown: null, would: 'one', freeGb: act, hourlyUsd: 0.5 }, [], 0]); // the watched pass writes nothing
      const first = await step(100, { grow_disk_host: 'one' });
      assert.deepEqual([aws.calls, aws.guest.one, first.outcome, growRows(root).get('one')?.outcome], [['one 150 to 250'], 250, 'ok', 'grown']);

      // C2 the CEO's ladder ends at 300, and a server at the end is not asked about again in this shortage
      room(170, both); await step(170, { grow_disk_host: 'two' });
      room(240, both); await step(240, { grow_disk_host: 'two' });
      room(310, both); await step(310, { grow_disk_host: 'two' });
      assert.deepEqual([aws.calls.slice(1), growRows(root).get('two')?.outcome, growRows(root).get('two')?.at], [['two 250 to 300'], 'capped', iso(240)]);

      // C3 with «every one»: never a spot, a machine of our own or one that ended; one server a pass
      room(400, { spot: stop, own: stop, gone: stop }); await step(400, { grow_disk_host: '*' });
      assert.equal(aws.calls.length, 2);

      // E1 it stopped taking work: the disk does not wait for the clean-up. The first change is asked for again an hour later at the earliest
      const quick = cloud({ one: 100 }), late = join(base, 'late'); mkdirSync(join(late, 'loop-agents/heal'), { recursive: true });
      const at = (min: number, free: number, measured = min) => { writeFileSync(join(late, 'loop-agents/heal/room.json'), JSON.stringify({ at: iso(measured), hosts: { one: { stage: 'stop', since: iso(0), reading: { freeGb: free } } } }));
        return diskGrowStep(late, { hosts: () => hosts, policy: policy({ grow_disk_host: 'one' }), now: () => new Date(START + min * MIN), ...market, grow: quick.grow }); };
      await at(5, stop); await at(10, stop);
      assert.deepEqual(quick.calls, ['one 100 to 200']);
      // E2 the cloud still works on the last change: later, not a failure
      const busy = await at(70, stop);
      assert.deepEqual([busy.outcome, growRows(late).get('one')?.outcome, quick.calls.length], ['ok', 'cooldown', 1]);
      // E3 an old reading, and a server short of memory only, are no reason to pay
      await at(300, stop, 200); await at(300, line.act_gb + 40);
      assert.equal(quick.calls.length, 1);
      // E4 the cloud refuses: said with its reason, and tried again an hour later, not every pass
      let tries = 0;
      const refuse = (min: number) => { writeFileSync(join(late, 'loop-agents/heal/room.json'), JSON.stringify({ at: iso(min), hosts: { one: { stage: 'stop', since: iso(0), reading: { freeGb: stop } } } }));
        return diskGrowStep(late, { hosts: () => hosts, policy: policy({ grow_disk_host: 'one' }), now: () => new Date(START + min * MIN), ...market, grow: async () => { tries++; throw Error('access refused'); } }); };
      const failed = await refuse(400); await refuse(405);
      assert.deepEqual([failed, tries], [{ outcome: 'fail', grown: 'one', volumeGb: null, error: 'access refused', why: 'one: access refused' }, 1]);

      // E5 a step dearer than replacing the server, or a server whose price nobody knows: said with both prices, not taken, and not asked again in this shortage
      const dear = cloud({ one: 100 }), small = join(base, 'small'); mkdirSync(join(small, 'loop-agents/heal'), { recursive: true });
      const priced = async (hourlyUsd: number | undefined, since: number, min: number) => { writeFileSync(join(small, 'loop-agents/heal/room.json'), JSON.stringify({ at: iso(min), hosts: { one: { stage: 'stop', since: iso(since), reading: { freeGb: stop } } } }));
        await diskGrowStep(small, { hosts: () => hosts, policy: policy({ grow_disk_host: 'one' }), now: () => new Date(START + min * MIN), ...market, hourlyUsd: () => hourlyUsd, grow: dear.grow }); return growRows(small).get('one'); };
      const no = await priced(0.1, 0, 10), again = await priced(0.1, 0, 200), unknown = await priced(undefined, 300, 310), yes = await priced(0.5, 500, 510);
      assert.deepEqual([no?.outcome, no?.price, again?.at, unknown?.outcome, unknown?.price], ['dearer', '100 GB more cost $9.12 a month, replacing the server $2.40', iso(10), 'dearer', '100 GB more cost $9.12 a month, and the price of this server is not known']);
      assert.deepEqual([dear.calls, yes?.outcome, yes?.price], [['one 100 to 200'], 'grown', '100 GB more cost $9.12 a month, replacing the server $12.00']);

      // C4 a server that served after its first check failed is enrolled, also while it is short of disk: it is not set up anew. One that never served stays open
      const enrolled = async (readyAt?: string) => {
        const dir = mkdtempSync(join(base, 'fleet-')); mkdirSync(join(dir, 'spot-workers')); mkdirSync(join(dir, 'machine-lifecycle'));
        writeFileSync(join(dir, 'spot-workers/fleet.json'), JSON.stringify({ workers: [{ host: 'one', provider: 'aws', market: 'on-demand', fixed: true, instanceId: 'i-one', tailnetIp: '100.64.0.1', state: 'ready', launchedAt: iso(-60), stateAt: iso(-50), ...(readyAt ? { readyAt } : {}) }], preemptions: [], lastLaunchAt: null }));
        writeFileSync(join(dir, 'machine-lifecycle/ledger.jsonl'), JSON.stringify({ at: iso(-55), old: 'before', fresh: 'one', reason: 'disk', step: 'autopsy', outcome: 'ok', fault: 'verify' }) + '\n');
        const short = fact('one', { registryHealth: 'degraded', readiness: { verdict: 'not-ready', at: iso(0), failed: ['disk'] } } as Partial<HostFact>);
        const pending = await recoverMachines(dir, { root: dir, now: new Date(START), askOp: () => {} } as unknown as SpotDeps, () => [short], [], true, [], []);
        return pending.has('one');
      };
      assert.deepEqual([await enrolled(iso(-30)), await enrolled(iso(-58)), await enrolled()], [false, true, true]);
      // C5 the message of the room check names this step, and after it the only thing left
      const on = { test_folders_host: '*', kept_work_host: '*', ended_run_state_host: '*', failed_copies_host: '*', leftover_copies_host: '*' };
      const say = (over: Partial<RoomPolicy>, h = hosts[0]!) => nextCommand(policy({ ...on, ...over }), h, new Date(START)).slice(0, 60);
      assert.deepEqual([say({}), say({ grow_disk_host: 'one' }), say({}, hosts[2])], ["eln ops-value set 'host-room.yaml#grow_disk_host' 'one' --by OP".slice(0, 60), "eln fleet park one --reason 'short of disk'", "eln fleet park spot --reason 'short of disk'"]);
      // C6 a machine of our own holds a person's work: whatever is switched on, the message names a command that only lists, and whose yes deleting needs
      for (const over of [{}, { ...on, grow_disk_host: '*' }]) assert.equal(whatHelps(policy(over), hosts[3]!, new Date(START)),
        " What would help: ssh own 'eln hand workspace gc --worktrees --json' . That command only lists: deleting anything there, or pruning its repository, needs the yes of its owner.");
      ctx.recorder.event('disk.grows', { first: aws.calls, quick: quick.calls, rows: readFileSync(join(root, 'loop-agents/heal/disk-grow.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as unknown) });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? (error.stack ?? error.message).replace(/\s+/gu, ' ') : String(error)); }
    finally { rmSync(base, { recursive: true, force: true }); }
  },
}];
