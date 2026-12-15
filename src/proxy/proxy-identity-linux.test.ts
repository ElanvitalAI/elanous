// CLAUDE-OP proxy on a Linux HQ host (12-03 · `eln proxy grant` refused «ancestry could not be fully observed»):
// procfs ProcLookup/ProcMeta over a fake /proc. Independent literals — the chains mirror the observed Linux HQ tree.
import { describe, expect, test } from 'bun:test';
import { grantPreflight, linuxProcLookup, linuxProcMeta, verifyProxyCaller, writeProxyGrant, type ProcFsRead } from './proxy-identity.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const U = 1000123;
const BOOT = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d\n';

type P = { pid: number; ppid: number; uid: number; name: string; argv: string[]; ticks: number; state?: string };
function fakeProc(procs: P[], drop: Record<string, true> = {}): ProcFsRead {
  const files = new Map<string, string>([['/proc/sys/kernel/random/boot_id', BOOT]]);
  for (const p of procs) {
    const tail = ['S', String(p.ppid), ...Array.from({ length: 17 }, () => '0'), String(p.ticks), '0', '0'];
    files.set(`/proc/${p.pid}/stat`, `${p.pid} (${p.name}) ${tail.join(' ')}\n`);
    files.set(`/proc/${p.pid}/status`, `Name:\t${p.name}\nUmask:\t0022\nState:\t${p.state ?? 'S (sleeping)'}\nTgid:\t${p.pid}\nPid:\t${p.pid}\nPPid:\t${p.ppid}\nUid:\t${p.uid}\t${p.uid}\t${p.uid}\t${p.uid}\n`);
    files.set(`/proc/${p.pid}/cmdline`, `${p.argv.join('\0')}\0`);
  }
  return (path) => (drop[path] ? undefined : files.get(path));
}

// tailscale ssh (person): tailscaled(951, root) → be-child ssh-monitor(2999, root) → be-child ssh(3000, U) → bash(3001) → bun eln(3002)
// Claude OP: tailscaled(951) → ssh-monitor(3899, root) → be-child ssh(3900, U) → bash(3901) → claude(4000, argv0 …/.local/bin/claude) → bash(4001) → bun(4002)
// sshd (person): sshd(800, root) → «sshd: user [priv]»(810, root) → «sshd: user@pts/0»(811, U) → bash(812) → bun(813)
const WORLD: P[] = [
  { pid: 951, ppid: 1, uid: 0, name: 'tailscaled', argv: ['/usr/sbin/tailscaled', '--state=/var/lib/tailscale/tailscaled.state'], ticks: 1745 },
  { pid: 2999, ppid: 951, uid: 0, name: 'tailscaled', argv: ['/usr/sbin/tailscaled', 'be-child', 'ssh-monitor', `--uid=${U}`], ticks: 4372505 },
  { pid: 3000, ppid: 2999, uid: U, name: 'tailscaled', argv: ['/usr/sbin/tailscaled', 'be-child', 'ssh', '--login-shell=/bin/bash', `--uid=${U}`], ticks: 4372506 },
  { pid: 3001, ppid: 3000, uid: U, name: 'bash', argv: ['-bash'], ticks: 4372511 },
  { pid: 3002, ppid: 3001, uid: U, name: 'bun', argv: ['bun', '/home/u/.local/share/elanous/bin/eln.mjs', 'proxy', 'grant'], ticks: 4372600 },
  { pid: 3899, ppid: 951, uid: 0, name: 'tailscaled', argv: ['/usr/sbin/tailscaled', 'be-child', 'ssh-monitor'], ticks: 4000000 },
  { pid: 3900, ppid: 3899, uid: U, name: 'tailscaled', argv: ['/usr/sbin/tailscaled', 'be-child', 'ssh'], ticks: 4000001 },
  { pid: 3901, ppid: 3900, uid: U, name: 'bash', argv: ['-bash'], ticks: 4000002 },
  { pid: 4000, ppid: 3901, uid: U, name: 'claude', argv: ['/home/u/.local/bin/claude', '--dangerously-skip-permissions'], ticks: 4000010 },
  { pid: 4001, ppid: 4000, uid: U, name: 'bash', argv: ['/bin/bash', '-c', 'eln proxy grant CLAUDE-OP --runtime 4000'], ticks: 4000020 },
  { pid: 4002, ppid: 4001, uid: U, name: 'bun', argv: ['bun', 'eln.mjs'], ticks: 4000021 },
  { pid: 800, ppid: 1, uid: 0, name: 'sshd', argv: ['sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups'], ticks: 900 },
  { pid: 810, ppid: 800, uid: 0, name: 'sshd', argv: ['sshd: user [priv]'], ticks: 5000000 },
  { pid: 811, ppid: 810, uid: U, name: 'sshd', argv: ['sshd: user@pts/0'], ticks: 5000001 },
  { pid: 812, ppid: 811, uid: U, name: 'bash', argv: ['-bash'], ticks: 5000002 },
  { pid: 813, ppid: 812, uid: U, name: 'bun', argv: ['bun', 'eln.mjs'], ticks: 5000003 },
];

describe('linux procfs lookup — kernel-observed ProcInfo', () => {
  test('reads uid · ppid · name · boot-qualified start; comm with spaces and parens parses', () => {
    const read = fakeProc([...WORLD, { pid: 77, ppid: 1, uid: U, name: 'a) b (c', argv: ['x'], ticks: 123 }]);
    expect(linuxProcLookup(read)(3000)).toEqual({ pid: 3000, ppid: 2999, uid: U, start: '11111822610015:4372506', name: 'tailscaled' });
    expect(linuxProcLookup(read)(77)?.start).toBe('11111822610015:123');
    expect(linuxProcMeta(read)(4000)).toEqual({ uid: U, ppid: 3901, argv0: '/home/u/.local/bin/claude' });
  });
  test('zombie · missing status · missing boot_id · pid 0 → undefined', () => {
    expect(linuxProcLookup(fakeProc([{ pid: 9, ppid: 1, uid: U, name: 'z', argv: [], ticks: 1, state: 'Z (zombie)' }]))(9)).toBeUndefined();
    expect(linuxProcLookup(fakeProc(WORLD, { '/proc/3000/status': true }))(3000)).toBeUndefined();
    expect(linuxProcLookup(fakeProc(WORLD, { '/proc/sys/kernel/random/boot_id': true }))(3000)).toBeUndefined();
    expect(linuxProcLookup(fakeProc(WORLD))(0)).toBeUndefined();
  });
  test('a pid recycled between the two stat reads → undefined', () => {
    const base = fakeProc(WORLD);
    let n = 0;
    const racy: ProcFsRead = (p) => (p === '/proc/3000/stat' && n++ > 0 ? '3000 (bash) S 1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 9999999 0 0\n' : base(p));
    expect(linuxProcLookup(racy)(3000)).toBeUndefined();
  });
});

describe('linux grant preflight — a person at a terminal, fail closed otherwise', () => {
  const read = fakeProc(WORLD);
  const lookup = linuxProcLookup(read);
  const meta = linuxProcMeta(read);
  test('ⓐ tailscale ssh terminal: the walk completes at the root ssh-monitor → grant claude pid 4000', () => {
    const v = grantPreflight({ selfPid: 3002, stdinIsTTY: true, runtimePid: 4000, lookup, meta, selfUid: U });
    expect(v.ok && [v.runtime.pid, v.runtime.name]).toEqual([4000, 'claude']);
  });
  test('ⓑ a shell under claude → agent-ancestor', () => {
    const v = grantPreflight({ selfPid: 4002, stdinIsTTY: true, runtimePid: 4000, lookup, meta, selfUid: U });
    expect(v.ok === false && [v.reason, v.line]).toEqual(['agent-ancestor', 'eln proxy grant: refused — this terminal runs inside claude (pid 4000); open your own terminal']);
  });
  test('ⓒ one middle hop unreadable (be-child ssh status gone) → ancestry-unknown', () => {
    const blind = fakeProc(WORLD, { '/proc/3000/status': true });
    const v = grantPreflight({ selfPid: 3002, stdinIsTTY: true, runtimePid: 4000, lookup: linuxProcLookup(blind), meta: linuxProcMeta(blind), selfUid: U });
    expect(v.ok === false && v.reason).toBe('ancestry-unknown');
  });
  test('ⓒ\' an ancestor whose cmdline cannot be read → ancestry-unknown (never name-only)', () => {
    const blind = fakeProc(WORLD, { '/proc/3001/cmdline': true });
    const v = grantPreflight({ selfPid: 3002, stdinIsTTY: true, runtimePid: 4000, lookup: linuxProcLookup(blind), meta: linuxProcMeta(blind), selfUid: U });
    expect(v.ok === false && v.reason).toBe('ancestry-unknown');
  });
  test('ⓓ sshd terminal: the walk completes at the root «sshd: [priv]» → ok', () => {
    const v = grantPreflight({ selfPid: 813, stdinIsTTY: true, runtimePid: 4000, lookup, meta, selfUid: U });
    expect(v.ok).toBe(true);
  });
  test('runtime check: a bash pid is not claude; a version-named Claude Code is claude by argv0', () => {
    const bash = grantPreflight({ selfPid: 3002, stdinIsTTY: true, runtimePid: 3901, lookup, meta, selfUid: U });
    expect(bash.ok === false && bash.reason).toBe('runtime-not-claude');
    const versioned = fakeProc(WORLD.map((p) => (p.pid === 4000 ? { ...p, name: '2.1.334' } : p)));
    const v = grantPreflight({ selfPid: 3002, stdinIsTTY: true, runtimePid: 4000, lookup: linuxProcLookup(versioned), meta: linuxProcMeta(versioned), selfUid: U });
    expect(v.ok).toBe(true);
  });
  test('verify: a descendant of the granted claude (pid ⊕ start) is the proxy; the person\'s shell is not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'proxy-linux-'));
    try {
      const now = Date.parse('2026-12-03T07:00:00Z');
      writeProxyGrant(dir, lookup(4000)!, now);
      expect(verifyProxyCaller({ stateRoot: dir, pid: 4002, lookup, now, selfUid: process.getuid?.(), session: null }).ok).toBe(true);
      const other = verifyProxyCaller({ stateRoot: dir, pid: 3002, lookup, now, selfUid: process.getuid?.(), session: null });
      expect(other.ok === false && other.reason).toBe('not-descendant');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});


test('procfs refuses an empty parent pid rather than treating it as init', () => {
  const base = fakeProc(WORLD);
  const malformed: ProcFsRead = (path) => path === '/proc/3000/status'
    ? base(path)?.replace('PPid:\t2999', 'PPid:\t') : base(path);
  expect(linuxProcLookup(malformed)(3000)).toBeUndefined();
  expect(linuxProcMeta(malformed)(3000)).toBeUndefined();
});
