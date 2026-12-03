// SIM — LAND-CHECKS-REMOTE-BY-CAPACITY: the 12-03 host world (mbp busy · gcp4 idle · aws1 medium · gcp1 = HQ) through the product's
// capacity ranking and the product's remote runner over a fake ssh world. Literal expectations (OPS-RULES 11) · no ssh · no git.
import { expect, test } from 'bun:test';
import { rankHostsByCapacity } from './land-check-hosts.js';
import { runRemoteCheck, slotVerdict, type RemoteIo } from './land-checks-remote.js';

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
  expect(slotVerdict('tsc', 'sysctl: unknown oid\n', SLOTS.slots)).toEqual({ ok: true, why: 'slots unmeasured', cap: null, running: null });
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
  // gcp4 125 GB → cap 12 · aws1 32 GB → cap 1 · each started tsc takes 9 GB of MemAvailable
  const running: Record<string, number> = { gcp4: 10, aws1: 0 };
  const avail: Record<string, number> = { gcp4: 30, aws1: 28 };
  const total: Record<string, number> = { gcp4: 125, aws1: 32 };
  const w = world(new Set());
  w.io.probe = (host) => ({ status: 0, stdout: probeOut(total[host]!, avail[host]!, running[host]!, 0) });
  const origSsh = w.io.ssh;
  w.io.ssh = (host, args, stdin, t) => { running[host]! += 1; avail[host]! -= 9; return origSsh(host, args, stdin, t); };
  const results = Array.from({ length: 6 }, (_, i) => runRemoteCheck('tsc', { pr: String(42400 + i), head: HEAD, main: MAIN, tree: '/repo', hosts }, w.io, SLOTS));
  expect(results.map(r => r.host || r.line.split(' ').at(-1))).toEqual(['gcp4', 'aws1', 'reason=no-free-slot', 'reason=no-free-slot', 'reason=no-free-slot', 'reason=no-free-slot']);
  expect(running).toEqual({ gcp4: 11, aws1: 1 });
  expect(results.slice(2).every(r => r.rc === 2)).toBe(true);
});

test('every host down → unmeasured rc 2 (the land retries next tick) — no local fallback onto HQ', () => {
  const hosts = rankHostsByCapacity(WORLD, POL, NOW).ordered;
  const w = world(new Set(['gcp4', 'aws1']));
  const tsc = runRemoteCheck('tsc', { pr: '42400', head: HEAD, main: MAIN, tree: '/repo', hosts }, w.io, RUN);
  expect([tsc.status, tsc.rc]).toEqual(['unmeasured', 2]);
  expect(w.ssh).toEqual(['tsc@gcp4', 'tsc@aws1']);
});
