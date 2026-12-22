// SPOT-GETS-WORK (12-22: spots stood ready for 7 to 170 minutes and got nothing). Process lifecycle (setsid, double-fork, sync-busy, reaper,
// Windows, inherited-fd) N/A: every process is a short child of the test.
import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { catchupArg, emptyFleet, loadSpotPolicy, runSpotNode, saveFleet, type SpotFacts, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { loadVmRosterPolicy, parseWorkSignal } from '../../../res-graphs/vm-roster.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const NOW = new Date('2026-12-22T08:43:56Z'), LONG_AGO = '2026-12-22T05:52:14.000Z';
const spot = (host: string, over: Partial<SpotWorker> = {}): SpotWorker => {
  const offer = loadSpotPolicy().offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
  return { host, offerId: offer.id, provider: 'aws', market: 'spot', region: offer.region, zone: offer.zone, type: offer.type, instanceId: `i-${host}`, publicIp: null,
    tailnetIp: null, hourlyUsd: 0.13, state: 'ready', stage: 'test', roles: ['gate', 'test'], launchedAt: LONG_AGO, stateAt: LONG_AGO, readyAt: LONG_AGO, ...over } as SpotWorker;
};
const factsOf = (test: number, workers: number, over: Partial<SpotFacts> = {}): SpotFacts => ({ at: NOW.toISOString(), autoscale: null, monthSpendUsd: 0, load: {}, leases: [], placed: {}, desk: {},
  demand: { stageLocal: true, measuredStages: ['test'], extra: workers, why: 'recorded', plan: [{ stage: 'test', forecast: test, servable: test, workers }] }, ...over } as SpotFacts);

test('a check started by hand is work: the facts node counts it, the guard keeps the spot, and an unread count is not zero', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-hand-'));
  const world = spotWorld(root, { now: NOW, placedBatches: () => ({}), deskRunning: () => ({}) });
  try {
    const verdict = async (marks: { status: number; stdout: string }) => {
      const base = world.deps();
      mkdirSync(join(base.root, 'spot-workers'), { recursive: true });
      saveFleet(base, { ...emptyFleet(), workers: [spot('spot-hand', { firstWorkAt: LONG_AGO, zeroWorkSince: LONG_AGO, lastBusyAt: LONG_AGO, lastDeskObservationAt: '2026-12-22T08:34:00.000Z' })] });
      const res: typeof base.res = (step, host, lease) => step === 'signal' ? { status: marks.status, stdout: `0.1 0.1 0.1 1/200 1\n8\n    3 sshd\n${marks.stdout}`, stderr: '' } : base.res(step, host, lease);
      const d = { ...base, stateRoot: root, deskJobs: () => [], askOp: () => {}, res };
      await runSpotNode('facts', d); await runSpotNode('guard', d);
      const facts = JSON.parse(readFileSync(join(base.root, 'spot-workers', 'facts.json'), 'utf8')) as SpotFacts;
      return [world.fleet().workers[0]!.zeroWorkSince, facts.handUnread];
    };
    expect(await verdict({ status: 0, stdout: 'hand-work 1\n' })).toEqual([undefined, undefined]);
    expect(await verdict({ status: 0, stdout: 'hand-work 0\n' })).toEqual([LONG_AGO, undefined]);
    // «not read» stays «not read»: named in the facts, and the spot is not judged workless on it
    for (const unread of [{ status: 0, stdout: '' }, { status: 255, stdout: '' }]) expect(await verdict(unread)).toEqual([undefined, ['spot-hand']]);
  } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
});

test('with the desk unread too, a spot at low load is idle only when its marks were read as zero', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-deskless-'));
  const world = spotWorld(root, { now: NOW, placedBatches: () => ({}), stageSlots: () => ({ at: NOW.toISOString(), stages: { pregate: { queueDepth: 0, localRoom: 8 }, test: { queueDepth: 0, localRoom: 8 } } }) } as Parameters<typeof spotWorld>[1]);
  try {
    const idleSince = async (marks: string) => {
      const base = world.deps();
      mkdirSync(join(base.root, 'spot-workers'), { recursive: true });
      saveFleet(base, { ...emptyFleet(), workers: [spot('spot-hand', { firstWorkAt: LONG_AGO })] });
      const res: typeof base.res = (step, host, lease) => step === 'signal' ? { status: 0, stdout: `0.1 0.1 0.1 1/200 1\n8\n${marks}`, stderr: '' } : base.res(step, host, lease);
      const d = { ...base, stateRoot: root, askOp: () => {}, res, deskJobs: () => { throw new Error('desk ledger unread'); } };
      await runSpotNode('facts', d);
      expect(JSON.parse(readFileSync(join(base.root, 'spot-workers', 'facts.json'), 'utf8')).desk).toBeNull();
      await runSpotNode('guard', d);
      return world.fleet().workers[0]!.idleSince;
    };
    expect(await idleSince('hand-work 0\n')).toBe(NOW.toISOString());
    for (const marks of ['', 'hand-work 1\n']) expect(await idleSince(marks)).toBeUndefined();
  } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
});

const FAKE_SSH = '#!/bin/bash\nexec env HOME="$SPOT_HOME" PATH="$SPOT_HOME/bin:$PATH" bash -c "${@: -1}"\n';
/** Two homes and the one stand-in: `ssh` runs the command on this machine as the spot. Every script and every other command is the real one. */
function machines() {
  const root = mkdtempSync(join(tmpdir(), 'spot-machines-')), hq = join(root, 'hq'), spotHome = join(root, 'spot');
  for (const d of [join(hq, '.bun', 'bin'), join(spotHome, 'bin'), join(spotHome, '.elanous', 'spot')]) mkdirSync(d, { recursive: true });
  const ssh = join(hq, '.bun', 'bin', 'ssh'); writeFileSync(ssh, FAKE_SSH); chmodSync(ssh, 0o755);
  const run = (script: string, ...args: string[]) => spawnSync('bash', [resolve('scripts/res', script), ...args], { encoding: 'utf8', env: { ...process.env, HOME: hq, SPOT_HOME: spotHome } });
  return { root, hq, spotHome, run };
}

test.skipIf(!existsSync('/proc/self'))('a real test run on a spot marks itself, the signal step counts it while it lives, and it leaves no mark', async () => {
  const m = machines(), marks = join(m.spotHome, '.cache', 'elanous-hand-work');
  const count = () => /^hand-work (\d+)$/m.exec(m.run('res-actuator.sh', 'signal', 'spot-hand').stdout)?.[1];
  const file = resolve(`src/kit/spot-hand-${process.pid}.test.ts`), go = join(m.root, 'go');
  try {
    expect(count()).toBe('0');
    // the count is no process line: the same reader that finds work on every other machine must not see work in it
    const line = m.run('res-actuator.sh', 'signal', 'spot-hand').stdout.split('\n').find(l => l.startsWith('hand-work'))!;
    expect(parseWorkSignal(`0 0 0 1/2 3\n8\n${line}`, loadVmRosterPolicy())?.busy).toBe(false);
    writeFileSync(file, `import { test } from 'bun:test'; import { existsSync } from 'node:fs'; test('waits', async () => { while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(20); }, 60_000);\n`);
    const child = spawn('bun', ['run', 'test:deterministic', file], { env: { ...process.env, HOME: m.spotHome }, stdio: 'ignore' });
    const done = new Promise<number | null>(r => child.on('exit', r));
    while (!existsSync(marks) && child.exitCode === null) await Bun.sleep(20);
    expect(count()).toBe('1');
    writeFileSync(join(marks, String(spawnSync('true').pid)), 'a run that was killed');
    expect(count()).toBe('1');
    writeFileSync(go, '');
    expect(await done).toBe(0);
    expect(count()).toBe('0');
    expect(readdirSync(marks)).toEqual([]);
  } finally { writeFileSync(go, ''); rmSync(file, { force: true }); rmSync(m.root, { recursive: true, force: true }); }
}, 90_000);

// Review of #50558: the guard allowed the launch and the launch door then refused every offer because one spot was idle.
test('one idle spot covers one machine of the shortfall and the rest is launched', async () => {
  const launched = async (want: number) => {
    const root = mkdtempSync(join(tmpdir(), 'spot-short-'));
    const world = spotWorld(root, { now: NOW, pressure: true, placedBatches: () => ({}), deskRunning: () => ({}) } as Parameters<typeof spotWorld>[1]);
    try {
      world.setPressure(true);
      const base = world.deps(), idle = { firstWorkAt: LONG_AGO, lastBusyAt: LONG_AGO, lastDeskObservationAt: NOW.toISOString() };
      mkdirSync(join(base.root, 'spot-workers'), { recursive: true });
      saveFleet(base, { ...emptyFleet(), workers: [spot('spot-idle', idle)] });
      writeFileSync(join(base.root, 'spot-workers', 'facts.json'), JSON.stringify(factsOf(0, 0, { demand: { extra: want, why: 'recorded' } as SpotFacts['demand'], runRateUsd: 0, hoursLeft: 100,
        autoscale: { at: NOW.toISOString(), pressureOn: true, sustained: true, why: 'recorded', onDemandStartAllowed: false } })));
      const d = { ...base, stateRoot: root, deskJobs: () => [], askOp: () => {} };
      await runSpotNode('guard', d);
      const denied = world.events().filter(e => e.kind === 'guard-deny' && e.action === 'launch').map(e => e.deny);
      if (!denied.length) await runSpotNode('launch', d);
      return [denied, world.calls.filter(c => c.startsWith('launch:')).length];
    } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
  };
  expect(await launched(3)).toEqual([[], 1]);
  expect((await launched(1))[1]).toBe(0);
});

test.skipIf(!existsSync('/proc/self'))('the real onboarding step leaves a spot whose disk check passes', () => {
  const m = machines(), sha = 'a'.repeat(40), probe = resourceProbes.find(p => p.includes('root_scratch=ok'))!;
  const passes = () => /^(root_scratch|data_disk)=ok$/m.test(spawnSync('bash', ['-c', probe], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: m.spotHome, TMPDIR: m.spotHome } }).stdout);
  try {
    writeFileSync(join(m.spotHome, 'bin', 'eln'), `#!/bin/bash\necho "0.0.0 ${sha}"\n`); chmodSync(join(m.spotHome, 'bin', 'eln'), 0o755);
    expect(passes()).toBe(false);
    const r = m.run('spot-actuator.sh', 'version', 'spot-new', JSON.stringify({ wantSha: sha, sourceDir: 'source/x', gateMirror: '~/gate.git', workDir: catchupArg(loadSpotPolicy(), null, '~/gate.git').workDir }));
    expect([r.status, r.status === 0 ? '' : r.stderr]).toEqual([0, '']);
    expect(passes()).toBe(true);
  } finally { rmSync(m.root, { recursive: true, force: true }); }
});
