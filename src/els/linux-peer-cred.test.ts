import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElsPty, ElsResult } from './core.js';
import {
  decodeLinuxSoPeerCred,
  isLinuxPeerPlatformSupported,
  linuxTicksToStartStamp,
  loadElsLinuxPeerCredPolicy,
  openLinuxLibcGetsockopt,
  parseLinuxBootIdTag,
  parseLinuxBootTimeSec,
  parseLinuxPidfdPid,
  parseLinuxProcStat,
  parseLinuxRealUid,
  parseLinuxUptimeMs,
  readLinuxPeerPidfdPid,
  readLinuxProcessIdentity,
  readLinuxProcessStartStamp,
  readLinuxRuntimeProcessIdentity,
  readLinuxSoPeerCred,
} from './linux-peer-cred.js';
import { baselineBeforePidLookup, inspectReadAncestry, peerIdentitySupported, verifyPanePeer } from './peer-seat.js';
import { elsSocketPath } from './protocol.js';
import { startElsServer } from './server.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

function statLine(opts: {
  pid: number;
  comm: string;
  state?: string;
  ppid: number;
  pgrp?: number;
  session: number;
  ttyNr: number;
  starttimeTicks: number;
}): string {
  const fieldsAfterComm = [
    opts.state ?? 'S',
    String(opts.ppid),
    String(opts.pgrp ?? opts.session),
    String(opts.session),
    String(opts.ttyNr),
    '-1', '4194304', '0', '0', '0', '0', '0', '0', '0', '0', '20', '0', '1', '0',
    String(opts.starttimeTicks),
    '1000000', '100',
  ];
  return `${opts.pid} (${opts.comm}) ${fieldsAfterComm.join(' ')}\n`;
}

function makeFakeProc(entries: Array<{
  pid: number;
  comm: string;
  state?: string;
  ppid: number;
  session: number;
  ttyNr: number;
  starttimeTicks: number;
  uid?: number;
}>, opts: { bootTimeSec?: number; bootId?: string; uptimeSec?: string } = {}): string {
  const bootTimeSec = opts.bootTimeSec ?? 1_700_000_000;
  const bootId = opts.bootId ?? '11111111-2222-3333-4444-555555555555';
  const procRoot = mkdtempSync(join(tmpdir(), 'els-linux-proc-'));
  cleanups.push(() => rmSync(procRoot, { recursive: true, force: true }));
  writeFileSync(join(procRoot, 'stat'), `cpu  0 0 0 0 0 0 0 0 0 0\nbtime ${bootTimeSec}\nprocesses 42\n`);
  if (opts.uptimeSec !== undefined) {
    writeFileSync(join(procRoot, 'uptime'), `${opts.uptimeSec} ${opts.uptimeSec}\n`);
  }
  const bootIdDir = join(procRoot, 'sys', 'kernel', 'random');
  mkdirSync(bootIdDir, { recursive: true });
  writeFileSync(join(bootIdDir, 'boot_id'), `${bootId}\n`);
  for (const e of entries) {
    const dir = join(procRoot, String(e.pid));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'stat'), statLine(e));
    writeFileSync(join(dir, 'status'), `Name:\t${e.comm}\nUid:\t${e.uid ?? 1000}\t${e.uid ?? 1000}\t${e.uid ?? 1000}\t${e.uid ?? 1000}\n`);
  }
  return procRoot;
}

function sendSocketJson<T = ElsResult>(socketPath: string, payload: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buf = '';
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn();
    };
    socket.on('error', (err) => finish(() => reject(err)));
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        finish(() => resolve(JSON.parse(line) as T));
      }
    });
    socket.on('connect', () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
  });
}

describe('FU-ELS-LINUX-PEER-CRED — SO_PEERCRED / SO_PEERPIDFD & /proc ancestry verification', () => {
  test('declarative YAML policy drives supportedPlatforms and failClosedOnUnreadableProc', () => {
    const policy = loadElsLinuxPeerCredPolicy();
    expect(policy.policyId).toBe('els-linux-peer-cred');
    expect(policy.supportedPlatforms).toContain('darwin');
    expect(policy.supportedPlatforms).toContain('linux');
    expect(policy.soPeerpidfd).toBe(77);
    expect(policy.requireBootId).toBe(true);
    expect(peerIdentitySupported('darwin')).toBe(true);
    expect(peerIdentitySupported('linux')).toBe(true);
    expect(peerIdentitySupported('win32')).toBe(false);
    expect(isLinuxPeerPlatformSupported('linux', { ...policy, supportedPlatforms: ['darwin'] })).toBe(false);
    expect(
      readLinuxProcessIdentity(100, { policy: { ...policy, failClosedOnUnreadableProc: false } }),
    ).toBeUndefined();
  });

  test('SO_PEERCRED and SO_PEERPIDFD decode cleanly, support glibc->musl fallback, and fail closed on errors', () => {
    const fakeSocket = { _handle: { fd: 11 } } as unknown as Socket;
    const ok = readLinuxSoPeerCred(fakeSocket, (_fd, level, optname, out) => {
      expect(level).toBe(1);
      expect(optname).toBe(17);
      out[0] = 4321;
      out[1] = 1000;
      out[2] = 1000;
      return { rc: 0, len: 12 };
    });
    expect(ok).toEqual({ pid: 4321, uid: 1000, gid: 1000 });

    expect(decodeLinuxSoPeerCred(new Int32Array([4321, 1000, 1000]), 12, -1)).toBeUndefined();
    expect(decodeLinuxSoPeerCred(new Int32Array([4321, 1000, 1000]), 8, 0)).toBeUndefined();
    expect(decodeLinuxSoPeerCred(new Int32Array([0, 1000, 1000]), 12, 0)).toBeUndefined();
    expect(readLinuxSoPeerCred({ _handle: { fd: -1 } } as unknown as Socket)).toBeUndefined();

    // SO_PEERPIDFD reads /proc/self/fdinfo/<pidfd>, rejects reaped (`Pid: -1`), and always closes pidfd.
    expect(parseLinuxPidfdPid('pos:\t0\nPid:\t4321\nNSpid:\t4321\n')).toBe(4321);
    expect(parseLinuxPidfdPid('pos:\t0\nPid:\t-1\n')).toBeUndefined();
    let closedFd = -1;
    const livePidfdPid = readLinuxPeerPidfdPid(fakeSocket, {
      reader: (_fd, level, optname, out) => {
        expect(level).toBe(1);
        expect(optname).toBe(77);
        out[0] = 99;
        return { rc: 0, len: 4 };
      },
      readText: () => 'pos:\t0\nPid:\t4321\n',
      closeFd: (fd) => { closedFd = fd; },
    });
    expect(livePidfdPid).toBe(4321);
    expect(closedFd).toBe(99);

    // Libc resolution falls back cleanly from missing glibc (`libc.so.6`) to musl on Alpine Linux,
    // and fails closed when no candidate libc is loadable.
    const tried: string[] = [];
    const muslHandle = openLinuxLibcGetsockopt(
      ['libc.so.6', 'libc.musl-x86_64.so.1'],
      (libName) => {
        tried.push(libName);
        if (libName === 'libc.so.6') throw new Error('ENOENT');
        return { getsockopt: () => 0 };
      },
    );
    expect(muslHandle).toBeDefined();
    expect(tried).toEqual(['libc.so.6', 'libc.musl-x86_64.so.1']);
    expect(openLinuxLibcGetsockopt(['libc.so.6'], () => { throw new Error('missing'); })).toBeUndefined();
  });

  test('/proc/<pid>/stat parser handles spaces/parens and generation stamp is immune to NTP btime clock jumps', () => {
    const raw = statLine({
      pid: 777,
      comm: 'node (worker 1)',
      ppid: 500,
      session: 500,
      ttyNr: 34817,
      starttimeTicks: 12_345,
    });
    const parsed = parseLinuxProcStat(raw);
    expect(parsed).toMatchObject({
      pid: 777,
      comm: 'node (worker 1)',
      state: 'S',
      ppid: 500,
      session: 500,
      ttyNr: 34817,
      starttimeTicks: 12_345n,
    });
    expect(parseLinuxBootTimeSec('cpu 0\nbtime 1700000000\n')).toBe(1700000000n);
    expect(parseLinuxRealUid('Name:\tels\nUid:\t1001\t1001\t1001\t1001\n')).toBe(1001);

    const bootTagA = parseLinuxBootIdTag('11111111-2222-3333-4444-555555555555\n')!;
    const bootTagB = parseLinuxBootIdTag('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\n')!;
    expect(bootTagA).toBeGreaterThan(0);
    expect(bootTagB).not.toBe(bootTagA);
    expect(parseLinuxBootIdTag('not-a-uuid')).toBeUndefined();

    // Generation stamp format matches /^\d+:\d+$/ and uses bootTag:starttimeTicks (independent of mutable btime).
    const stamp = linuxTicksToStartStamp(bootTagA, 500n, 100, undefined, 1_700_000_000n)!;
    const rawFloorMs = 1_700_000_005_000;
    expect(stamp.start).toBe(`${bootTagA}:500`);
    expect(/^\d+:\d+$/.test(stamp.start)).toBe(true);
    expect(stamp.startedMs).toBe(rawFloorMs + 1010);
    const id = { pid: 777, ppid: 500, session: 500, tty: 34817, start: stamp.start, startedMs: stamp.startedMs };
    expect(baselineBeforePidLookup(id, 777, rawFloorMs + 500)).toBeUndefined();
    expect(baselineBeforePidLookup(id, 777, rawFloorMs + 1010)).toBeUndefined();
    expect(baselineBeforePidLookup(id, 777, rawFloorMs + 1011)).toEqual(id);

    // With /proc/uptime present, any process born in an earlier 10ms tick passes immediately,
    // while same-tick processes wait for SO_PEERPIDFD verification instead of false-accepting PID reuse.
    expect(parseLinuxUptimeMs('10.05 20.10\n')).toBe(10_050);
    const lookupNow = 1_700_000_010_050;
    const earlierTickStamp = linuxTicksToStartStamp(bootTagA, 1004n, 100, { uptimeMs: 10_050, nowMs: lookupNow })!;
    const earlierTickId = { pid: 778, ppid: 500, session: 500, tty: 34817, start: earlierTickStamp.start, startedMs: earlierTickStamp.startedMs };
    expect(baselineBeforePidLookup(earlierTickId, 778, lookupNow)).toEqual(earlierTickId);
    const sameTickStamp = linuxTicksToStartStamp(bootTagA, 1005n, 100, { uptimeMs: 10_050, nowMs: lookupNow })!;
    const sameTickId = { pid: 779, ppid: 500, session: 500, tty: 34817, start: sameTickStamp.start, startedMs: sameTickStamp.startedMs };
    expect(baselineBeforePidLookup(sameTickId, 779, lookupNow)).toBeUndefined();

    // Mutating /proc/stat btime (NTP wall-clock step) does NOT alter start stamps for live processes,
    // whereas changing boot_id (reboot) produces a distinct generation stamp.
    const procRoot = makeFakeProc([
      { pid: 600, comm: 'els-daemon', ppid: 1, session: 600, ttyNr: 34817, starttimeTicks: 900, uid: 1000 },
    ], { bootTimeSec: 1_700_000_000, uptimeSec: '20.00' });
    const beforeId = readLinuxProcessIdentity(600, { procRoot })!;
    const beforeStart = readLinuxProcessStartStamp(600, { procRoot })!;
    const beforeRuntime = readLinuxRuntimeProcessIdentity(600, { procRoot })!;
    writeFileSync(join(procRoot, 'stat'), 'cpu  0 0 0 0\nbtime 1700003600\n');
    expect(readLinuxProcessIdentity(600, { procRoot })?.start).toBe(beforeId.start);
    expect(readLinuxProcessStartStamp(600, { procRoot })).toBe(beforeStart);
    expect(readLinuxRuntimeProcessIdentity(600, { procRoot })?.start).toBe(beforeRuntime.start);

    writeFileSync(join(procRoot, 'sys', 'kernel', 'random', 'boot_id'), 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\n');
    expect(readLinuxProcessStartStamp(600, { procRoot })).not.toBe(beforeStart);
  });

  test('live els server socket authorizes fresh (<10ms) and steady Linux human reads while blocking reused PID, pane descendant, daemon, or zombie', async () => {
    const procRoot = makeFakeProc([
      { pid: 100, comm: 'login', ppid: 1, session: 100, ttyNr: 34817, starttimeTicks: 500, uid: 1000 },
      { pid: 200, comm: 'zsh', ppid: 100, session: 100, ttyNr: 34817, starttimeTicks: 600, uid: 1000 },
      { pid: 300, comm: 'els', ppid: 200, session: 100, ttyNr: 34817, starttimeTicks: 700, uid: 1000 },
      // Freshly spawned Linux CLI born in the exact same 10ms kernel tick as uptime=10.00s (age < 10ms).
      { pid: 301, comm: 'els-fresh', ppid: 200, session: 100, ttyNr: 34817, starttimeTicks: 1000, uid: 1000 },
      { pid: 250, comm: 'pane-shell', ppid: 100, session: 100, ttyNr: 34817, starttimeTicks: 650, uid: 1000 },
      { pid: 350, comm: 'hand-proc', ppid: 250, session: 100, ttyNr: 34817, starttimeTicks: 750, uid: 1000 },
      { pid: 400, comm: 'daemon', ppid: 1, session: 400, ttyNr: 0, starttimeTicks: 800, uid: 1000 },
      { pid: 500, comm: 'zombie', state: 'Z', ppid: 200, session: 100, ttyNr: 34817, starttimeTicks: 850, uid: 1000 },
    ], { uptimeSec: '10.00' });

    const stateRoot = mkdtempSync(join(tmpdir(), 'els-linux-srv-'));
    cleanups.push(() => rmSync(stateRoot, { recursive: true, force: true }));
    let activePeerPid: number | undefined = 300;
    let activePidfdPid: number | undefined = undefined;

    const started = await startElsServer({
      stateRoot,
      seatLookup: async () => undefined,
      stall: false,
      mailWake: false,
      peerCredDeps: {
        peerPid: () => activePeerPid,
        peerPidfdPid: () => activePidfdPid,
        processIdentity: (pid) => readLinuxProcessIdentity(pid, { procRoot }),
      },
      spawn: (): ElsPty => ({
        id: 'pty-linux-1',
        pid: 250,
        isAlive: () => true,
        write: () => {},
        renderScreen: async () => 'linux-peer-screen-ok\n',
        onExit: () => {},
        kill: () => {},
      }),
    });
    expect('server' in started).toBe(true);
    if (!('server' in started)) return;
    cleanups.push(() => started.close());

    const opened = started.core.newPane({ ws: 'WS-LINUX', cwd: stateRoot, command: ['sh'] });
    expect(opened.exitCode).toBe(0);
    const pane = (JSON.parse(opened.message) as { pane: string }).pane;
    const sockPath = elsSocketPath(stateRoot);

    // 1. Steady human session chain (pid 300 -> 200 -> 100) -> read ALLOWED over real socket.
    activePeerPid = 300;
    activePidfdPid = undefined;
    const humanRead = await sendSocketJson<ElsResult>(sockPath, { op: 'read', pane });
    expect(humanRead.exitCode).toBe(0);
    expect(humanRead.message).toContain('linux-peer-screen-ok');

    // 2. Freshly spawned Linux CLI (< 10ms old, same kernel tick, pid 301):
    //    - With live SO_PEERPIDFD matching pid 301 -> both read AND attach (strict human ancestry) ALLOWED!
    activePeerPid = 301;
    activePidfdPid = 301;
    const freshHumanRead = await sendSocketJson<ElsResult>(sockPath, { op: 'read', pane });
    expect(freshHumanRead.exitCode).toBe(0);
    expect(freshHumanRead.message).toContain('linux-peer-screen-ok');
    const freshHumanAttach = await sendSocketJson<{ type?: string; screen?: string; exitCode?: number }>(sockPath, { op: 'attach', pane, cols: 80, rows: 24 });
    expect(freshHumanAttach.type).toBe('frame');
    expect(freshHumanAttach.screen).toContain('linux-peer-screen-ok');

    //    - With dead/reused SO_PEERPIDFD (Pid: -1 -> undefined) on same-tick pid 301 -> attach DENIED fail-closed!
    activePeerPid = 301;
    activePidfdPid = undefined;
    const reusedPidDenied = await sendSocketJson<ElsResult>(sockPath, { op: 'attach', pane, cols: 80, rows: 24 });
    expect(reusedPidDenied.exitCode).toBe(1);

    // 3. Pane descendant (pid 350 -> pane shell 250) without pane credential -> read DENIED over real socket.
    activePeerPid = 350;
    activePidfdPid = undefined;
    const paneDenied = await sendSocketJson<ElsResult>(sockPath, { op: 'read', pane });
    expect(paneDenied.exitCode).toBe(1);
    expect(paneDenied.message).toContain('pane credential required');

    // 4. Daemon without controlling TTY (`ttyNr === 0`, pid 400) -> attach DENIED fail-closed,
    //    while clock-step-invariant start stamp & runtime identity still resolve for daemon/holder identity.
    activePeerPid = 400;
    const daemonDenied = await sendSocketJson<ElsResult>(sockPath, { op: 'attach', pane, cols: 80, rows: 24 });
    expect(daemonDenied.exitCode).toBe(1);
    const expectedBootTag = parseLinuxBootIdTag('11111111-2222-3333-4444-555555555555')!;
    expect(readLinuxProcessStartStamp(400, { procRoot })).toBe(`${expectedBootTag}:800`);
    expect(readLinuxRuntimeProcessIdentity(400, { procRoot })).toMatchObject({
      pid: 400,
      ppid: 1,
      uid: 1000,
      start: `${expectedBootTag}:800`,
      name: 'daemon',
    });

    // 5. Zombie process (pid 500) -> attach DENIED fail-closed.
    activePeerPid = 500;
    const zombieDenied = await sendSocketJson<ElsResult>(sockPath, { op: 'attach', pane, cols: 80, rows: 24 });
    expect(zombieDenied.exitCode).toBe(1);

    // 6. Missing /proc entry -> attach DENIED fail-closed.
    activePeerPid = 9999;
    const missingDenied = await sendSocketJson<ElsResult>(sockPath, { op: 'attach', pane, cols: 80, rows: 24 });
    expect(missingDenied.exitCode).toBe(1);

    // 7. Pane peer verification works cleanly over Linux /proc identities.
    const peerId = readLinuxProcessIdentity(350, { procRoot })!;
    const shellId = readLinuxProcessIdentity(250, { procRoot })!;
    expect(
      verifyPanePeer(
        350,
        peerId,
        pane,
        () => ({ pid: 250, start: shellId.start, generation: 'gen-linux-1' }),
        () => [{ pane, pid: 250 }],
        (pid) => readLinuxProcessIdentity(pid, { procRoot }),
      ),
    ).toBe(true);

    // 8. Unreadable boot_id refuses ancestry fail-closed.
    rmSync(join(procRoot, 'sys', 'kernel', 'random', 'boot_id'));
    expect(
      inspectReadAncestry(300, readLinuxProcessIdentity(300, { procRoot }), [], {
        identity: (pid) => readLinuxProcessIdentity(pid, { procRoot }),
      }),
    ).toEqual({ kind: 'unknown' });
  });
});
