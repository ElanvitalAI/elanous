import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { machineSwitchesOn } from './machine-switches.js';
import { machineLifecycle, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { growRootVolume } from '../../../res-graphs/machine-live.js';
import type { SimWorldScenario } from '../types.js';

/** A synthetic provider volume and guest filesystem behind the real door and the real lifecycle graph. */
async function world(volumeGb: number, run: (w: ReturnType<typeof build>) => Promise<void>) {
  const w = build(volumeGb);
  try {
    await machineSwitchesOn(w.root);
    await run(w);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
}
function build(volumeGb: number) {
  const root = mkdtempSync(join(tmpdir(), 'disk-ladder-'));
  const s = { volume: volumeGb, guest: volumeGb, usedGb: volumeGb - 10, cooldown: false, ssm: true, ssh: true, provision: true,
    busy: false, serving: true, resized: [] as number[], calls: [] as string[] };
  const host = { host: 'worker', paid: true, preemptible: false, paidApproved: true, hq: false, roles: [], health: 'healthy', priority: 1,
    ncpu: null, note: null, source: 'ledger' } as unknown as HostFact;
  const expand = () => { const before = s.guest; s.guest = s.volume; return `guest_kb=${before}:${s.guest}`; };
  const provider = async (_bin: string, _service: string, step: string, ...args: string[]): Promise<string> => {
    switch (step) {
      case 'describe-instances': return JSON.stringify({ Reservations: [{ Instances: [{ InstanceId: 'i-sim', RootDeviceName: '/dev/sda1',
        BlockDeviceMappings: [{ DeviceName: '/dev/sda1', Ebs: { VolumeId: 'vol-sim' } }] }] }] });
      case 'describe-volumes': return JSON.stringify({ Volumes: [{ VolumeId: 'vol-sim', State: 'in-use', Size: s.volume }] });
      case 'describe-volumes-modifications': return JSON.stringify({ VolumesModifications: [] });
      case 'modify-volume':
        if (s.cooldown) throw Object.assign(Error('Command failed'), { stderr: 'An error occurred (VolumeModificationRateExceeded)' });
        s.volume = Number(args[args.indexOf('--size') + 1]); s.resized.push(s.volume);
        return '{}';
      case 'send-command': if (!s.ssm) throw Error('InvalidInstanceId'); return JSON.stringify({ Command: { CommandId: 'cmd-sim' } });
      case 'wait': return '';
      case 'get-command-invocation': return JSON.stringify({ StandardOutputContent: expand() });
      default: throw Error('unexpected ' + step);
    }
  };
  const ssh = async () => s.ssh ? { status: 0, stdout: expand(), stderr: '' } : { status: 255, stdout: '', stderr: 'unreachable' };
  const call = (name: string) => { s.calls.push(name); };
  const doors: MachineDoors = {
    async provision() { call('launch'); if (!s.provision) throw Error('Unverified worker: tailnetIp'); return 'fresh'; },
    async join() {}, async verify() { return true; }, live() { call('live'); }, withdraw() { call('withdraw'); },
    busy: () => s.busy, serving: () => s.serving,
    retire() { call('retire'); }, async deleteDevice() {}, async terminate() { call('terminate'); }, async reuse() {},
    escalate(step) { call('alarm ' + step); },
    growDisk: next => growRootVolume(provider, 'i-sim', next, { ssh, wait: async () => {} }),
    async reclaim() { call('clean'); return s.guest - s.usedGb; },
    hold() { call('hold'); },
  };
  let n = 0;
  const tick = () => machineLifecycle(root, { ...host, diskFreeMb: (s.guest - s.usedGb) * 1024 } as HostFact,
    { measuredAt: new Date(++n * 1000).toISOString(), diskPercent: s.usedGb / s.guest * 100, outcome: 'ready' }, doors);
  const rows = (step: string) => readFileSync(join(root, 'machine-lifecycle/ledger.jsonl'), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).filter(r => r.step === step);
  return { root, s, doors, tick, rows, state: () => JSON.parse(readFileSync(join(root, 'machine-lifecycle/worker.json'), 'utf8')) };
}

export const ladderScenes = {
  'normal ladder: 150 grows only, 250 grows to 300 and prepares a fresh machine': () => world(150, async ({ s, tick }) => {
    await tick();
    assert.deepEqual([s.resized, s.guest, s.calls], [[250], 250, []]);
    await tick();
    assert.deepEqual(s.resized, [250], 'enough room changes nothing');
    s.usedGb = 240;
    await tick();
    assert.deepEqual(s.resized, [250, 300]);
    assert.deepEqual(s.calls, ['launch', 'live', 'withdraw', 'retire', 'terminate']);
  }),
  'six-hour limit: a refused resize is a cooldown, not a failure': () => world(150, async ({ s, tick, rows }) => {
    s.cooldown = true;
    await tick();
    assert.deepEqual(rows('grow').map(r => [r.outcome, r.volumeGb, r.targetGb, r.error]), [['cooldown', 150, 250, '']]);
    assert.deepEqual(s.calls, []);
    s.cooldown = false;
    await tick();
    assert.deepEqual(s.resized, [250]);
  }),
  'guest expansion failure: retried alone, over ssh, without a second resize': () => world(150, async ({ s, tick, rows }) => {
    s.volume = 190; s.ssm = false; s.ssh = false;
    await tick();
    assert.match(rows('grow')[0].error, /ssm · ssh rc=255/);
    assert.deepEqual([s.resized, s.guest], [[], 150]);
    s.ssh = true;
    await tick();
    assert.deepEqual([s.resized, s.guest, rows('grow')[1].outcome], [[], 190, 'expanded']);
    assert.deepEqual(s.calls, []);
  }),
  'failed preparation: the old machine stays in service and the preparation goes on': () => world(250, async ({ s, tick, rows, state }) => {
    s.provision = false;
    await assert.rejects(tick(), /failed at provision/);
    assert.equal(rows('provision')[0].error, 'Unverified worker: tailnetIp', 'the unverified field is named');
    assert.deepEqual([s.guest, s.calls.includes('withdraw'), s.calls.includes('hold')], [300, false, false]);
    s.provision = true;
    await tick();
    assert.deepEqual(s.resized, [300], 'the preparation does not resize again');
    assert.deepEqual(s.calls.slice(-5), ['launch', 'live', 'withdraw', 'retire', 'terminate']);
    assert.equal(state().preparing, undefined);
  }),
  'handover: running work outlives the drain window, then the old machine retires': () => world(250, async ({ s, doors, tick, rows, state }) => {
    s.busy = true;
    const realNow = Date.now;
    let skew = 0;
    Date.now = () => realNow() + skew;
    doors.wait = async () => { skew += 600_000; };
    try { await tick(); } finally { Date.now = realNow; }
    assert.deepEqual([rows('drain')[0].outcome, s.calls, state().successor], ['wait', ['launch', 'live', 'withdraw'], 'fresh']);
    s.busy = false; s.serving = false;
    await tick();
    assert.equal(s.calls.includes('retire'), false, 'never retire while the replacement is down');
    s.serving = true;
    await tick();
    assert.deepEqual(s.calls.slice(-3), ['withdraw', 'retire', 'terminate']);
    assert.equal(s.calls.filter(c => c === 'launch').length, 1, 'one replacement for one machine');
  }),
  'cap: clean first, then hold new work with one alarm': () => world(300, async ({ s, tick }) => {
    s.provision = false;
    await assert.rejects(tick());
    await assert.rejects(tick());
    assert.deepEqual(s.resized, []);
    assert.deepEqual([s.calls.filter(c => c === 'clean').length, s.calls.filter(c => c === 'hold').length,
      s.calls.filter(c => c.startsWith('alarm disk:')).length], [2, 1, 1]);
  }),
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DISK-LADDER-100-200-300',
  title: 'A short disk grows by the ladder and hands over to a fresh machine without stopping work',
  async run(ctx) {
    for (const [name, scene] of Object.entries(ladderScenes)) { await scene(); ctx.recorder.event('disk-ladder', { scene: name }); }
    return { ok: true };
  },
}];
