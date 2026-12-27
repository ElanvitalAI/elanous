import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostFactsEvents, probeHost } from './hosts.js';
import { loadCapacityPolicy } from '../kit/resource-facts/capacity.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import type { WorldActorEvent } from '../resource-ledger/world-ledger-events.js';
import * as ob from '../kit/host-liveness/observations.js';

// Run the actual remote command through a local shell with deterministic system-command fixtures.
function probe(mem: string, disk: string) {
  const ssh = ((_cmd: string, args: string[]) => {
    const setup = `sysctl() { if [ "$2" = hw.ncpu ]; then echo 8; else echo '{ 1.25 2 3 }'; fi; }
cat() { return 1; }
awk() { case "$*" in *meminfo*) printf '%s' '${mem}';; *) command awk "$@";; esac; }
df() { printf 'Filesystem 1024-blocks Used Available Capacity Mounted\nfixture 50000000 1000 ${disk} 1%% /\n'; }
`;
    return spawnSync('sh', ['-c', setup + args[args.length - 1]], { encoding: 'utf8' });
  }) as typeof spawnSync;
  return probeHost('test-remote-not-local', { ssh, tailnetPresence: () => 'unknown' });
}

test('SSH probe keeps disk in its own field when RAM prints nothing', () => {
  expect(probe('', '1024')).toMatchObject({ reachable: true, ncpu: 8, load1: 1.25, memAvailGb: null, diskFreeMb: 1 });
  expect(probe('', 'bad')).toMatchObject({ reachable: true, memAvailGb: null, diskFreeMb: null });
  expect(probe('1048576', '2048')).toMatchObject({ reachable: true, memAvailGb: 1, diskFreeMb: 2 });
});

// HOST-PROBE-RC-NOT-TRANSPORT ⊕ WIN-PS51-OVER-SSH (12-17 elangram): a host whose shell answers but cannot run the POSIX probe is
// asked once more through PowerShell 5.1; ssh's own transport failure (stderr «ssh: …») keeps rc 255 and gets no second ssh.
type R = { status: number | null; stdout: string; stderr: string };
const scripted = (...answers: R[]) => {
  const calls: string[][] = [];
  const ssh = ((_c: string, args: string[]) => { calls.push(args); return answers[Math.min(calls.length - 1, answers.length - 1)]; }) as unknown as typeof spawnSync;
  return { calls, probe: () => probeHost('test-remote-not-local', { ssh, tailnetPresence: () => 'unknown' }) };
};
test('an empty remote load is unmeasured while a real zero is measured', () => {
  expect(scripted({ status: 0, stdout: '8\n\n1048576\n2048\n', stderr: '' }).probe()).toMatchObject({ reachable: false, load1: null });
  expect(scripted({ status: 0, stdout: '8\n0\n1048576\n2048\n', stderr: '' }).probe()).toMatchObject({ reachable: true, load1: 0, ncpu: 8 });
});
test('transport failure keeps rc 255 and makes one ssh call', () => {
  for (const stderr of ['ssh: connect to host x port 22: Operation timed out', '', 'client_loop: send disconnect: Broken pipe', 'Received disconnect from 1.2.3.4',
    'ssh_exchange_identification: read: Connection reset by peer', 'kex_exchange_identification: Connection closed by remote host',
    'mux_client_request_session: read from master failed: Broken pipe', 'Disconnected from 1.2.3.4 port 22', 'Host key verification failed.',
    'Connection timed out during banner exchange', 'Permission denied (publickey).', 'Connection refused',
    // r1 should 1: ssh's own mid-session drop lines are transport too (no second ssh · still downs a dark host)
    'packet_write_wait: Connection to 1.2.3.4 port 22: Broken pipe', 'Read from remote host 1.2.3.4: Operation timed out',
    'Connection to 1.2.3.4 closed by remote host.']) {
    const s = scripted({ status: 255, stdout: '', stderr });
    expect(s.probe()).toMatchObject({ reachable: false, rc: 255 });
    expect(s.calls.length).toBe(1);
  }
  expect(scripted({ status: null, stdout: '', stderr: '' }).probe()).toMatchObject({ reachable: false, rc: null });
});
test('a Windows shell (POSIX probe fails, even rc 255) is measured through PowerShell 5.1', () => {
  const s = scripted({ status: 255, stdout: '', stderr: '지정된 경로를 찾을 수 없습니다.' }, { status: 0, stdout: '14\r\n0.56\r\n19457444\r\n697054008\r\n', stderr: '' });
  expect(s.probe()).toMatchObject({ reachable: true, ncpu: 14, load1: 0.56, memAvailGb: 19 });
  // r1 should 2: the PS probe formats the load with InvariantCulture, never the culture-bound -f operator
  const script = Buffer.from(s.calls[1]!.at(-1)!, 'base64').toString('utf16le');
  // r1 m1: the fully qualified type name (PS 5.1 TypeNotFound claim closed without argument)
  expect(script).toContain('[System.Globalization.CultureInfo]::InvariantCulture');
  expect(script).not.toMatch(/"\{0:F2\}" -f/);
  expect(s.calls[1]!.slice(-9, -2)).toEqual(['cmd', '/c', '%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass']);
});
test('the second answer decides the rc: 255 stays transport · other rc = answered, not measurable · why names both', () => {
  // r1 should 1: both shells answered in their own words (255 each) → answered, not measurable (1) · a silent or ssh-own 255 stays 255
  expect(scripted({ status: 255, stdout: '', stderr: '지정된 경로를 찾을 수 없습니다.' }, { status: 255, stdout: '', stderr: 'The term is not recognized' }).probe()).toMatchObject({ reachable: false, rc: 1 });
  expect(scripted({ status: 255, stdout: '', stderr: 'x' }, { status: 255, stdout: '', stderr: '' }).probe()).toMatchObject({ reachable: false, rc: 255 });
  expect(scripted({ status: 255, stdout: '', stderr: 'x' }, { status: 255, stdout: '', stderr: 'client_loop: send disconnect: Broken pipe' }).probe()).toMatchObject({ reachable: false, rc: 255 });
  expect(scripted({ status: 255, stdout: '', stderr: 'x' }, { status: null, stdout: '', stderr: '' }).probe()).toMatchObject({ reachable: false, rc: null });
  // r1 should 2: a first answer with a real exit proved the host reached — a second that times out keeps the first rc (not transport)
  expect(scripted({ status: 0, stdout: 'not posix', stderr: '' }, { status: null, stdout: '', stderr: '' }).probe()).toMatchObject({ reachable: false, rc: 0, why: 'unparsable probe' });
  expect(scripted({ status: 1, stdout: '', stderr: 'awk: not found' }, { status: null, stdout: '', stderr: '' }).probe()).toMatchObject({ reachable: false, rc: 1 });
  expect(scripted({ status: 1, stdout: '', stderr: 'awk: not found' }, { status: 255, stdout: '', stderr: 'client_loop: send disconnect: Broken pipe' }).probe()).toMatchObject({ reachable: false, rc: 1 });
  const one = scripted({ status: 1, stdout: '', stderr: 'awk: not found' }, { status: 127, stdout: '', stderr: 'cmd: not found' }).probe();
  expect(one).toMatchObject({ reachable: false, rc: 127 });
  expect(one.why).toContain('ps51: cmd: not found');
  expect(scripted({ status: 0, stdout: 'not posix', stderr: '' }, { status: 0, stdout: 'still not', stderr: '' }).probe()).toMatchObject({ reachable: false, rc: 0, why: 'unparsable probe' });
});
test('wiring: probe rc → observation → transport judgement (rc 1 answered · 255 transport)', () => {
  const policy = ob.loadHostObservationPolicy();
  const judge = (status: number | null, stderr: string, second?: R) => {
    const p = scripted({ status, stdout: '', stderr }, ...(second ? [second] : [])).probe();
    const row = ob.hostObservation({ host: p.host, signal: 'probe', ok: p.reachable, source: 'test', ...(p.rc !== undefined ? { rc: p.rc } : {}) });
    return ob.isTransportFail(row, policy);
  };
  expect(judge(255, '지정된 경로', { status: 1, stdout: '', stderr: 'z' })).toBe(false);
  expect(judge(255, 'ssh: connect to host x port 22: Connection refused')).toBe(true);
  expect(judge(null, '')).toBe(true);
});
test('scene: a dark host (255 · empty stderr or client_loop) is still downed after 3 lease probes · a Windows host is not', () => {
  const policy = ob.loadHostObservationPolicy();
  const now = new Date('2026-12-17T05:00:00Z');
  const rows = (host: string, answers: R[][]) => answers.map((a, i) => {
    const p = scripted(...a).probe();
    return ob.hostObservation({ host, signal: 'probe', ok: p.reachable, source: 'guardian:lease-probe', at: new Date(now.getTime() - (3 - i) * 60_000).toISOString(), ...(p.rc !== undefined ? { rc: p.rc } : {}) });
  });
  const dark = rows('dark', [[{ status: 255, stdout: '', stderr: '' }], [{ status: 255, stdout: '', stderr: 'client_loop: send disconnect: Broken pipe' }], [{ status: 255, stdout: '', stderr: '' }]]);
  const win = rows('win', [0, 1, 2].map(() => [{ status: 255, stdout: '', stderr: '지정된 경로를 찾을 수 없습니다.' }, { status: 1, stdout: '', stderr: 'blocked' }]));
  // r1 should 1 (a): both answers 255 in the remote's own words → not down · (b) second answer a silent 255 → down
  const win255 = rows('win255', [0, 1, 2].map(() => [{ status: 255, stdout: '', stderr: '지정된 경로를 찾을 수 없습니다.' }, { status: 255, stdout: '', stderr: 'The term is not recognized' }]));
  const gone = rows('gone', [0, 1, 2].map(() => [{ status: 255, stdout: '', stderr: '지정된 경로를 찾을 수 없습니다.' }, { status: 255, stdout: '', stderr: '' }]));
  // r1 should 1: ssh's mid-session drop lines (packet_write_wait · Read from remote host · Connection to … closed) still down a dark host
  const dropped = rows('dropped', [[{ status: 255, stdout: '', stderr: 'packet_write_wait: Connection to 1.2.3.4 port 22: Broken pipe' }], [{ status: 255, stdout: '', stderr: 'Read from remote host 1.2.3.4: Operation timed out' }], [{ status: 255, stdout: '', stderr: 'Connection to 1.2.3.4 closed by remote host.' }]]);
  // r1 should 2: first answer exit 0 unparsable · second times out ×3 → reached each time → not down
  const slow = rows('slow', [0, 1, 2].map(() => [{ status: 0, stdout: 'not posix', stderr: '' }, { status: null, stdout: '', stderr: '' }]));
  const ready = (host: string) => ({ host, health: 'ready', reason: null, hq: false });
  const j = ob.judgeHostHealth(['dark', 'win', 'win255', 'gone', 'dropped', 'slow'].map(ready), [...dark, ...win, ...win255, ...gone, ...dropped, ...slow], policy, now);
  expect(j.transitions.map(t => `${t.host}→${t.to}`).sort()).toEqual(['dark→down', 'dropped→down', 'gone→down']);
});

// BUSY-CORES-NOT-LOAD: the real remote command over totals of a server up for months. awk's own `print` turns these into 1.32861e+10.
test('the CPU totals of a long-running server arrive as whole numbers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proc-stat-'));
  try {
    const stat = join(dir, 'stat');
    writeFileSync(stat, 'cpu  1234567891 0 1000000007 9876543210 1000000003 0 175000001 0 0 0\ncpu0 1 0 1 1 1 0 1 0 0 0\n');
    const ssh = ((_cmd: string, args: string[]) => spawnSync('sh', ['-c', `sysctl() { if [ "$2" = hw.ncpu ]; then echo 8; else echo '{ 1.25 2 3 }'; fi; }
cat() { return 1; }
awk() { case "$*" in *meminfo*) printf '%s' 1048576;; */proc/stat*) command awk "$1" '${stat}';; *) command awk "$@";; esac; }
df() { printf 'Filesystem 1024-blocks Used Available Capacity Mounted\nfixture 50000000 1000 2048 1%% /\n'; }
${args[args.length - 1]}`], { encoding: 'utf8' })) as typeof spawnSync;
    expect(probeHost('test-remote-not-local', { ssh, tailnetPresence: () => 'unknown' }).cpuTicks).toMatchObject({ total: 13286111112, idle: 9876543210 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('this machine is read too, not only the ones over ssh', () => {
  const ticks = { total: 10, idle: 4, at: '2026-12-22T11:00:00.000Z' };
  expect(probeHost(hostname().split('.')[0]!.toLowerCase(), { localTicks: () => ticks }).cpuTicks).toEqual(ticks);
});
// The real local path, twice, on the machine that runs this test: the first has no answer yet, the second is judged by the cores in use.
test.skipIf(process.platform !== 'linux')('two probes of this machine are judged by its cores in use', async () => {
  const me = hostname().split('.')[0]!.toLowerCase(), policy = { ...loadCapacityPolicy(), cpuSpanMinSec: 0 };
  const events: WorldActorEvent[] = [{ event: 'world-actor', at: new Date(Date.now() - 1_000).toISOString(), by: 'test',
    actor: { id: `host:${me}`, kind: 'host', mode: 'owner', host: me, registered: true, meta: { roles: ['gate'], capacity: { cpu_by_use: 1 } } } } as WorldActorEvent];
  const step = () => {
    const now = new Date();
    events.push(...hostFactsEvents([{ ...probeHost(me), paid: false }], [...foldWorld(events, now).actors], {}, now, 'loop:guardian/lease', undefined, false, policy));
    return resolveFacts({ actors: [...foldWorld(events, new Date()).actors], now: new Date(), policy: null, ledger: null, hqHost: null }).hosts.find(h => h.host === me)!;
  };
  expect(step().loadAverage ?? null).toBeNull();
  await Bun.sleep(400);
  const second = step();
  expect(second.loadAverage).toBeNumber();
  const used = foldWorld(events, new Date()).actors.find(a => a.id === `host:${me}`)!.meta.cpuUsed;
  expect(used).toBeNumber();
  expect(second.load1).toBe(used as number);
});
