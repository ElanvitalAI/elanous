// SIM — LAND-CHECKS-REMOTE-BY-CAPACITY: the 12-03 host world (mbp busy · gcp4 idle · aws1 medium · gcp1 = HQ) through the product's
// capacity ranking and the product's remote runner over a fake ssh world. Literal expectations (OPS-RULES 11) · no ssh · no git.
import { expect, test } from 'bun:test';
import { rankHostsByCapacity } from './land-check-hosts.js';
import { spawnSync } from 'node:child_process';
import { memFloorGb, resultLine, runRemoteCheck, SLOT_PROBE, slotVerdict, type RemoteIo } from './land-checks-remote.js';

// 출처: #42361 — graphs/policies/land-checks-remote.yaml capacity (literal copy, independent of the product file)
const POL = { minFreeCores: 4, maxLoadPerCpu: 0.85, maxFactAgeMin: 15 };
const RUN = { sshConnectTimeoutSec: 10, copyTimeoutSec: 60, timeoutSec: { tsc: 900, isolation: 900 } };
const NOW = Date.parse('2026-12-04T00:30:00Z');
const at = '2026-12-04T00:26:00Z';
const WORLD = [
  { host: 'mbp', ncpu: 12, load1: 30, loadAt: at, health: 'healthy' },
  { host: 'gcp1', ncpu: 16, load1: 1, loadAt: at, health: 'healthy', hq: true },
  { host: 'aws1', ncpu: 16, load1: 6, loadAt: at, health: 'healthy' },
  { host: 'gcp4', ncpu: 32, load1: 3, loadAt: at, health: 'healthy' },
];
const HEAD = 'a'.repeat(40); const MAIN = 'b'.repeat(40);

function world(down: Set<string>) {
  const ssh: string[] = [];
  const io: RemoteIo = {
    createBundle: () => '/tmp/sim/check.bundle',
    copy: () => true,
    ssh: (host, _args, stdin) => {
      const kind = stdin.endsWith('isolation-remote.sh') ? 'ISOLATION' : 'TSC';
      ssh.push(`${kind.toLowerCase()}@${host}`);
      if (down.has(host)) return { status: 255, stdout: '', stderr: 'ssh: connect to host port 22: Connection timed out' };
      return { status: 0, stdout: `${kind}_PREFLIGHT result=passed main=${MAIN} head=${HEAD}\n`, stderr: '' };
    },
    removeLocal: () => {},
    now: () => NOW,
  };
  return { io, ssh };
}

test('quota error from remote command is unmeasured without a preflight result', () => {
  const w = world(new Set());
  w.io.ssh = () => ({ status: 1, stdout: '', stderr: 'API rate limit exceeded for GitHub REST core' });
  const result = runRemoteCheck('tsc', { pr: '42400', head: HEAD, main: MAIN, tree: '/repo', hosts: ['gcp4'] }, w.io, RUN);
  expect([result.status, result.rc, result.line, result.tried]).toEqual([
    'unmeasured', 2, '', [{ host: 'gcp4', status: 'unmeasured', why: 'no-result' }],
  ]);
});

test('both land checks run on the host with the most room — never mbp (busy), never gcp1 (HQ)', () => {
  const hosts = rankHostsByCapacity(WORLD, POL, NOW).ordered;
  expect(hosts).toEqual(['gcp4', 'aws1']);
  const w = world(new Set());
  const tsc = runRemoteCheck('tsc', { pr: '42400', head: HEAD, main: MAIN, tree: '/repo', hosts }, w.io, RUN);
  const iso = runRemoteCheck('isolation', { pr: '42400', head: HEAD, main: MAIN, tree: '/repo', hosts }, w.io, RUN);
  expect([tsc.status, tsc.host, iso.status, iso.host]).toEqual(['passed', 'gcp4', 'passed', 'gcp4']);
  expect(w.ssh).toEqual(['tsc@gcp4', 'isolation@gcp4']);
});

test('gcp4 unreachable → the next host by capacity (aws1) answers · HQ still never tried', () => {
  const hosts = rankHostsByCapacity(WORLD, POL, NOW).ordered;
  const w = world(new Set(['gcp4']));
  const iso = runRemoteCheck('isolation', { pr: '42400', head: HEAD, main: MAIN, tree: '/repo', hosts }, w.io, RUN);
  expect([iso.status, iso.host, iso.rc]).toEqual(['passed', 'aws1', 0]);
  expect(iso.tried).toEqual([{ host: 'gcp4', status: 'unmeasured', why: 'ssh-255' }, { host: 'aws1', status: 'passed' }]);
  expect(w.ssh).toEqual(['isolation@gcp4', 'isolation@aws1']);
});

// ── RAM slots: the 12-04 00:3x gcp4 overload (125 GB · 6 land tsc ⊕ a pregate tsc · mem 104/125 GB · load 107 · ssh timeouts) ──
// 출처: #42361 — graphs/policies/land-checks-remote.yaml slots (literal copy, independent of the product file)
const SLOTS = { ...RUN, slots: { memReserveGb: 16, memGb: { tsc: 9, isolation: 3 } } };
const kb = (gb: number) => String(gb * 1048576);
/** MemTotal · MemAvailable (GB) · running tsc · running isolation gates → the probe's four lines */
const probeOut = (total: number, avail: number, tsc: number, iso: number) => [kb(total), kb(avail), String(tsc), String(iso)].join('\n');

test('slotVerdict: free RAM and the per-host cap decide', () => {
  expect(slotVerdict('tsc', probeOut(125, 100, 2, 0), SLOTS.slots)).toEqual({ ok: true, why: 'slot 3/12', cap: 12, running: 2 });
  expect(slotVerdict('tsc', probeOut(125, 21, 7, 0), SLOTS.slots)).toEqual({ ok: false, why: 'mem available 21 GB < 9 + 16 reserve', cap: 12, running: 7 });
  expect(slotVerdict('tsc', probeOut(125, 60, 12, 0), SLOTS.slots).why).toBe('slots full: 12 tsc ⊕ 0 isolation ≈ 108 GB of 109 GB');
  expect(slotVerdict('isolation', probeOut(64, 40, 0, 2), SLOTS.slots)).toEqual({ ok: true, why: 'slot 3/16', cap: 16, running: 2 });
  for (const output of ['', 'sysctl: unknown oid\n', '100\n50\n', '100\n50\n-1\n0', '100\n101\n0\n0']) {
    expect(slotVerdict('tsc', output, SLOTS.slots)).toEqual({ ok: false, why: 'slots unmeasured', cap: null, running: null });
  }
});

function overloadWorld(mem: Record<string, string>) {
  const w = world(new Set());
  w.io.probe = (host) => { w.ssh.push(`probe@${host}`); return { status: 0, stdout: mem[host] ?? '' }; };
  return w;
}

test('gcp4 full (7 tsc · 21 GB free) → the next land tsc is NOT piled on — it runs on aws1', () => {
  const hosts = rankHostsByCapacity(WORLD, POL, NOW).ordered;
  const w = overloadWorld({ gcp4: probeOut(125, 21, 7, 0), aws1: probeOut(64, 50, 0, 0) });
  const tsc = runRemoteCheck('tsc', { pr: '42400', head: HEAD, main: MAIN, tree: '/repo', hosts }, w.io, SLOTS);
  expect([tsc.status, tsc.host]).toEqual(['passed', 'aws1']);
  expect(tsc.tried).toEqual([{ host: 'gcp4', status: 'skipped', why: 'mem available 21 GB < 9 + 16 reserve' }, { host: 'aws1', status: 'passed' }]);
  expect(w.ssh).toEqual(['probe@gcp4', 'probe@aws1', 'tsc@aws1']);
});

test('six concurrent lands against two hosts: each host holds at most its RAM cap — the rest wait (no-free-slot), none piles on', () => {
  const hosts = ['gcp4', 'aws1'];
  // gcp4 125 GB → cap 12 · aws1 64 GB with 28 GB free → room for 1 · each started tsc takes 9 GB of MemAvailable
  const running: Record<string, number> = { gcp4: 10, aws1: 0 };
  const avail: Record<string, number> = { gcp4: 30, aws1: 28 };
  const total: Record<string, number> = { gcp4: 125, aws1: 64 };
  const w = world(new Set());
  w.io.probe = (host) => ({ status: 0, stdout: probeOut(total[host]!, avail[host]!, running[host]!, 0) });
  const origSsh = w.io.ssh;
  w.io.ssh = (host, args, stdin, t) => { running[host]! += 1; avail[host]! -= 9; return origSsh(host, args, stdin, t); };
  const results = Array.from({ length: 6 }, (_, i) => runRemoteCheck('tsc', { pr: String(42400 + i), head: HEAD, main: MAIN, tree: '/repo', hosts }, w.io, SLOTS));
  expect(results.map(r => r.host || r.line.split(' ').at(-1))).toEqual(['gcp4', 'aws1', 'reason=no-free-slot', 'reason=no-free-slot', 'reason=no-free-slot', 'reason=no-free-slot']);
  expect(running).toEqual({ gcp4: 11, aws1: 1 });
  expect(results.slice(2).every(r => r.rc === 2)).toBe(true);
});

test('fresh memory facts route a low-RAM host away even when its CPU is idle', () => {
  const policy = { ...POL, minMemAvailGb: 12 };
  const hosts = rankHostsByCapacity([
    { host: 'gcp4', ncpu: 32, load1: 2, loadAt: at, memAvailGb: 8 },
    { host: 'aws1', ncpu: 16, load1: 6, loadAt: at, memAvailGb: 40 },
    { host: 'gcp1', ncpu: 64, load1: 0, loadAt: at, memAvailGb: 100, hq: true },
  ], policy, NOW);
  expect(hosts.ordered).toEqual(['aws1']);
  expect(hosts.skipped).toContainEqual({ host: 'gcp4', why: 'free RAM 8 GB < 12 GB' });
  expect(hosts.skipped).toContainEqual({ host: 'gcp1', why: 'hq' });
});

test('failed host probes skip the hosts and cannot produce a passing remote check', () => {
  const w = world(new Set());
  w.io.probe = () => ({ status: 255, stdout: '' });
  const result = runRemoteCheck('isolation', { pr: '42400', head: HEAD, main: MAIN, tree: '/repo', hosts: ['gcp4', 'aws1'] }, w.io, SLOTS);
  expect([result.status, result.rc, w.ssh]).toEqual(['unmeasured', 2, []]);
  expect(result.tried).toEqual([{ host: 'gcp4', status: 'skipped', why: 'probe exit 255' }, { host: 'aws1', status: 'skipped', why: 'probe exit 255' }]);
});

// ── TRAIN-TSC-SPOT-RESERVE-VS-PREGATE (12-08): pregate slots carve the spot's MemAvailable to 14.5 GB — the train tsc (floor 9 ⊕ 16 = 25 GB)
// must not be co-placed with the running pregate: it is refused there and runs on the next host. Done-when: no-result ratio 0 (the check
// measured and passed, never «no-free-slot»), the host intersection with the running-pregate host is empty, and the floor stays 25 GB. ──
test('TRAIN-TSC-SPOT-RESERVE-VS-PREGATE: spot at 14.5 GB under a running pregate → the train tsc runs elsewhere (intersection ∅ · floor 25 GB)', () => {
  const hosts = ['spot', 'aws1']; // capacity ranking: spot first by idle CPU
  const w = overloadWorld({ spot: probeOut(64, 14.5, 1, 0), aws1: probeOut(64, 50, 0, 0) }); // spot: 1 running tsc (the pregate)
  const tsc = runRemoteCheck('tsc', { pr: '44076', head: HEAD, main: MAIN, tree: '/repo', hosts }, w.io, SLOTS);
  expect([tsc.status, tsc.host, tsc.rc]).toEqual(['passed', 'aws1', 0]);
  expect(tsc.tried).toEqual([{ host: 'spot', status: 'skipped', why: 'mem available 15 GB < 9 + 16 reserve' }, { host: 'aws1', status: 'passed' }]);
  expect(w.ssh).toEqual(['probe@spot', 'probe@aws1', 'tsc@aws1']);
  // the train tsc host ∩ the running-pregate host = ∅ (never co-placed on the same spot)
  const runningPregateHosts = new Set(['spot']);
  expect([tsc.host, ...tsc.tried.filter(t => t.status !== 'skipped').map(t => t.host)].filter(h => runningPregateHosts.has(h))).toEqual([]);
  // the memory floor stayed the slot gate's own YAML numbers (9 tsc ⊕ 16 reserve = 25 GB)
  expect(memFloorGb('tsc', SLOTS.slots)).toBe(SLOTS.slots.memGb.tsc + SLOTS.slots.memReserveGb);
  expect(SLOTS.slots.memGb.tsc + SLOTS.slots.memReserveGb).toBe(25);
  // the 1h record has no no-result refusal: the check measured (passed), not «no-free-slot» / «no-result»
  expect(tsc.line).not.toMatch(/no-result|no-free-slot/);
});

test('remote isolation gate failure is a failure, not a host fallback', () => {
  const w = world(new Set());
  w.io.ssh = host => { w.ssh.push(`isolation@${host}`); return { status: 1, stdout: 'ISOLATION_PREFLIGHT result=failed\n', stderr: '' }; };
  const result = runRemoteCheck('isolation', { pr: '42400', head: HEAD, main: MAIN, tree: '/repo', hosts: ['gcp4', 'aws1'] }, w.io, RUN);
  expect([result.status, result.rc, w.ssh]).toEqual(['failed', 1, ['isolation@gcp4']]);
});

test('every host down → unmeasured rc 2 (the land retries next tick) — no local fallback onto HQ', () => {
  const hosts = rankHostsByCapacity(WORLD, POL, NOW).ordered;
  const w = world(new Set(['gcp4', 'aws1']));
  const tsc = runRemoteCheck('tsc', { pr: '42400', head: HEAD, main: MAIN, tree: '/repo', hosts }, w.io, RUN);
  expect([tsc.status, tsc.rc]).toEqual(['unmeasured', 2]);
  expect(w.ssh).toEqual(['tsc@gcp4', 'tsc@aws1']);
});

test('SLOT_PROBE measures this host (macOS or Linux): the probe output parses into a slot verdict, never «slots unmeasured»', () => {
  // 12-06: the Linux-only probe (/proc/meminfo · pgrep -c) answered «slots unmeasured» on every macOS gate host → 0 land checks.
  const r = spawnSync('sh', ['-c', SLOT_PROBE], { encoding: 'utf8', timeout: 10_000 });
  expect(r.status).toBe(0);
  const lines = r.stdout.trim().split(/\s+/);
  expect(lines).toHaveLength(4);
  expect(lines.every(l => /^\d+$/.test(l))).toBe(true);
  expect(Number(lines[0])).toBeGreaterThan(Number(lines[1]));
  // A huge reserve still parses (a measured «mem available» refusal), which proves the probe was read.
  expect(slotVerdict('tsc', r.stdout, { memReserveGb: 0, memGb: { tsc: 0.001, isolation: 0.001 } }).why).not.toBe('slots unmeasured');
});

test('SLOT_PROBE fails closed when pgrep cannot run: the count line is not a number → «slots unmeasured»', () => {
  // A PATH without pgrep (exit 127) must not read as «0 running checks» and over-admit a host.
  const r = spawnSync('sh', ['-c', `pgrep() { return 2; }; ${SLOT_PROBE}`], { encoding: 'utf8', timeout: 10_000 });
  const lines = r.stdout.trim().split(/\s+/);
  expect(lines.slice(2)).toEqual(['x', 'x']);
  expect(slotVerdict('tsc', r.stdout, { memReserveGb: 0, memGb: { tsc: 0.001, isolation: 0.001 } }).why).toBe('slots unmeasured');
});

// ── LAND-TSC-EMPTY-HOST (12-06): `TSC_PREFLIGHT result=unmeasured … host= secs=2` · ~5 «STOP tsc-preflight rc=2» refusals/h ──
// The seat checkout that runs the land carried the pre-#42914 probe: msb1 · mbp (macOS) answered, the probe could not be read,
// both were «skipped» and the land stopped in 2 s with no host. Edge scenes: probe unreadable · every host full → wait · never empty in 2 s.
// 출처: graphs/policies/land-checks-remote.yaml slots.wait_sec 120 · poll_sec 15 (literal copy)
const WAIT = { ...RUN, slots: { memReserveGb: 16, memGb: { tsc: 9, isolation: 3 }, waitSec: 120, pollSec: 15 } };

function clockWorld() {
  const w = world(new Set());
  let t = NOW; const sleeps: number[] = [];
  w.io.now = () => t;
  w.io.sleep = (ms) => { sleeps.push(ms); t += ms; };
  return { ...w, sleeps };
}

test('12-06 replay: msb1 · mbp probes answer but cannot be read → fail closed at once, but the line says slots-unmeasured (not no-free-slot)', () => {
  const w = clockWorld();
  w.io.probe = (host) => { w.ssh.push(`probe@${host}`); return { status: 0, stdout: '' }; };
  const tsc = runRemoteCheck('tsc', { pr: '42934', head: HEAD, main: MAIN, tree: '/repo', hosts: ['msb1', 'mbp'] }, w.io, WAIT);
  expect([tsc.status, tsc.host, tsc.rc, tsc.line]).toEqual(['unmeasured', '', 2, 'TSC_PREFLIGHT result=unmeasured reason=slots-unmeasured']);
  expect(w.ssh).toEqual(['probe@msb1', 'probe@mbp']);
  expect(w.sleeps).toEqual([]);
});

test('one host full ⊕ one probe unreadable → waits for the full host; a freed slot there runs the check', () => {
  const w = clockWorld();
  let probes = 0;
  w.io.probe = (host) => { probes++; return { status: 0, stdout: host === 'mbp' ? 'garbage' : probes > 2 ? probeOut(512, 300, 0, 0) : probeOut(64, 20, 4, 0) }; };
  const tsc = runRemoteCheck('tsc', { pr: '42934', head: HEAD, main: MAIN, tree: '/repo', hosts: ['msb1', 'mbp'] }, w.io, WAIT);
  expect([tsc.status, tsc.host, w.sleeps]).toEqual(['passed', 'msb1', [15000]]);
});

test('every capacity host busy → the land waits for a slot (re-probe every 15 s) and runs when one frees — not unmeasured in 2 s', () => {
  const w = clockWorld();
  let probes = 0;
  // msb1 and mbp both full for the first 3 rounds (45 s) · then msb1 frees one slot
  w.io.probe = (host) => { probes++; const freed = probes > 6 && host === 'msb1'; return { status: 0, stdout: freed ? probeOut(512, 300, 1, 0) : probeOut(64, 20, 4, 0) }; };
  const tsc = runRemoteCheck('tsc', { pr: '42935', head: HEAD, main: MAIN, tree: '/repo', hosts: ['msb1', 'mbp'] }, w.io, WAIT);
  expect([tsc.status, tsc.host, tsc.rc, tsc.secs]).toEqual(['passed', 'msb1', 0, 45]);
  expect(w.sleeps).toEqual([15000, 15000, 15000]);
  expect(tsc.tried).toEqual([{ host: 'msb1', status: 'passed' }]);
});

test('every host full for the whole wait → no-free-slot after wait_sec (bounded) · the tried list is the last round only', () => {
  const w = clockWorld();
  w.io.probe = () => ({ status: 0, stdout: probeOut(64, 20, 4, 0) });
  const tsc = runRemoteCheck('tsc', { pr: '42936', head: HEAD, main: MAIN, tree: '/repo', hosts: ['msb1', 'mbp'] }, w.io, WAIT);
  expect([tsc.status, tsc.host, tsc.rc, tsc.line]).toEqual(['unmeasured', '', 2, 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot waited=120s']);
  expect(w.sleeps).toEqual(Array(8).fill(15000));
  expect(tsc.tried.map(t => t.host)).toEqual(['msb1', 'mbp']);
  expect(w.ssh).toEqual([]);
});

test('slow probes (4 s each) still wait the full wait_sec — the last sleep is the remainder, then one re-probe at the deadline', () => {
  const w = clockWorld();
  let t0 = 0; const probeAt: number[] = [];
  const now0 = w.io.now; t0 = now0();
  w.io.probe = () => { probeAt.push(w.io.now() - t0); w.io.sleep!(4000); w.sleeps.pop(); return { status: 0, stdout: probeOut(64, 20, 4, 0) }; };
  const tsc = runRemoteCheck('tsc', { pr: '42938', head: HEAD, main: MAIN, tree: '/repo', hosts: ['msb1'] }, w.io, WAIT);
  expect(tsc.line).toBe('TSC_PREFLIGHT result=unmeasured reason=no-free-slot waited=124s');
  expect(probeAt.at(-1)).toBe(120000);
});

test('unreachable hosts (probe exit 255) do not make the land wait — nothing to wait for', () => {
  const w = clockWorld();
  w.io.probe = () => ({ status: 255, stdout: '' });
  const tsc = runRemoteCheck('tsc', { pr: '42937', head: HEAD, main: MAIN, tree: '/repo', hosts: ['msb1', 'mbp'] }, w.io, WAIT);
  expect([tsc.status, tsc.rc, tsc.line, w.sleeps, w.ssh]).toEqual(['unmeasured', 2, 'TSC_PREFLIGHT result=unmeasured reason=no-reachable-host', [], []]);
});

test('the land output says why it is unmeasured and which runner code ran (12-06: `host= secs=2` only)', () => {
  const r = { kind: 'tsc' as const, host: '', status: 'unmeasured' as const, rc: 2, line: 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot waited=120s', errors: [], secs: 120, tried: [] };
  expect(resultLine('tsc', r, MAIN, HEAD, ['src/land-graph/land-checks-remote.ts'])).toBe(
    `TSC_PREFLIGHT result=unmeasured main=${MAIN} head=${HEAD} host= secs=120 reason=no-free-slot waited=120s runner=stale(land-checks-remote.ts)`);
  expect(resultLine('tsc', { ...r, host: 'msb1', status: 'passed', rc: 0, line: 'TSC_PREFLIGHT result=passed', secs: 44 }, MAIN, HEAD, [])).toBe(
    `TSC_PREFLIGHT result=passed main=${MAIN} head=${HEAD} host=msb1 secs=44`);
});
