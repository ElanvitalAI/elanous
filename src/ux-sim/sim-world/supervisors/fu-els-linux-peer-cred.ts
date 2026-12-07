/**
 * SIM-WORLD scenario: SUP-FU-ELS-LINUX-PEER-CRED
 * Exercises the live `els/server` Unix socket read/attach authorization path with Linux
 * `SO_PEERCRED` / `SO_PEERPIDFD` decoding and clock-step-invariant `/proc` ancestry across deterministic seeds.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElsPty, ElsResult } from '../../../els/core.js';
import {
  loadElsLinuxPeerCredPolicy,
  readLinuxProcessIdentity,
  readLinuxProcessStartStamp,
  readLinuxSoPeerCred,
} from '../../../els/linux-peer-cred.js';
import { peerIdentitySupported } from '../../../els/peer-seat.js';
import { elsSocketPath, startElsServer } from '../../../els/server.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function statLine(pid: number, comm: string, ppid: number, session: number, ttyNr: number, ticks: number, state = 'S'): string {
  const rest = [
    state, String(ppid), String(session), String(session), String(ttyNr),
    '-1', '4194304', '0', '0', '0', '0', '0', '0', '0', '0', '20', '0', '1', '0',
    String(ticks), '1000000', '100',
  ];
  return `${pid} (${comm}) ${rest.join(' ')}\n`;
}

function sendReq(socketPath: string, payload: Record<string, unknown>): Promise<ElsResult> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buf = '';
    let settled = false;
    const done = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      fn();
    };
    socket.on('error', (err) => done(() => reject(err)));
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) done(() => resolve(JSON.parse(buf.slice(0, nl).trim()) as ElsResult));
    });
    socket.on('connect', () => {
      socket.write(`${JSON.stringify(payload)}\n`);
    });
  });
}

async function runLinuxPeerCredSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadElsLinuxPeerCredPolicy();
  const procRoot = mkdtempSync(join(tmpdir(), `sim-linux-proc-s${seed}-`));
  const stateRoot = mkdtempSync(join(tmpdir(), `sim-linux-srv-s${seed}-`));
  const basePid = 1000 + seed * 100;
  const loginPid = basePid + 1;
  const shellPid = basePid + 2;
  const humanPid = basePid + 3;
  const freshHumanPid = basePid + 8;
  const paneShellPid = basePid + 4;
  const handPid = basePid + 5;
  const daemonPid = basePid + 6;
  const zombiePid = basePid + 7;
  let closeServer: (() => Promise<void>) | undefined;
  try {
    writeFileSync(join(procRoot, 'stat'), `cpu  0 0 0 0\nbtime ${1_700_000_000 + seed}\n`);
    writeFileSync(join(procRoot, 'uptime'), '10.00 10.00\n');
    const bootIdDir = join(procRoot, 'sys', 'kernel', 'random');
    mkdirSync(bootIdDir, { recursive: true });
    writeFileSync(join(bootIdDir, 'boot_id'), `11111111-2222-3333-4444-55555555550${seed % 10}\n`);
    const entries = [
      { pid: loginPid, comm: 'login', ppid: 1, session: loginPid, ttyNr: 34817, ticks: 100, state: 'S' },
      { pid: shellPid, comm: 'zsh', ppid: loginPid, session: loginPid, ttyNr: 34817, ticks: 200, state: 'S' },
      { pid: humanPid, comm: 'els (cli)', ppid: shellPid, session: loginPid, ttyNr: 34817, ticks: 300, state: 'S' },
      { pid: freshHumanPid, comm: 'els-fresh', ppid: shellPid, session: loginPid, ttyNr: 34817, ticks: 1000, state: 'S' },
      { pid: paneShellPid, comm: 'pane-sh', ppid: loginPid, session: loginPid, ttyNr: 34817, ticks: 250, state: 'S' },
      { pid: handPid, comm: 'hand', ppid: paneShellPid, session: loginPid, ttyNr: 34817, ticks: 350, state: 'S' },
      { pid: daemonPid, comm: 'daemon', ppid: 1, session: daemonPid, ttyNr: 0, ticks: 400, state: 'S' },
      { pid: zombiePid, comm: 'zombie', ppid: shellPid, session: loginPid, ttyNr: 34817, ticks: 450, state: 'Z' },
    ];
    for (const e of entries) {
      const dir = join(procRoot, String(e.pid));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'stat'), statLine(e.pid, e.comm, e.ppid, e.session, e.ttyNr, e.ticks, e.state));
      writeFileSync(join(dir, 'status'), `Name:\t${e.comm}\nUid:\t1000\t1000\t1000\t1000\n`);
    }

    const fakeSocket = { _handle: { fd: 7 } } as unknown as Socket;
    const cred = readLinuxSoPeerCred(fakeSocket, (_fd, _lvl, _opt, out) => {
      out[0] = humanPid;
      out[1] = 1000;
      out[2] = 1000;
      return { rc: 0, len: policy.ucredBytes };
    }, policy);

    let activePid: number | undefined = humanPid;
    let activePidfdPid: number | undefined = undefined;
    const started = await startElsServer({
      stateRoot,
      seatLookup: async () => undefined,
      stall: false,
      mailWake: false,
      peerCredDeps: {
        peerPid: () => activePid,
        peerPidfdPid: () => activePidfdPid,
        processIdentity: (pid) => readLinuxProcessIdentity(pid, { procRoot, policy }),
      },
      spawn: (): ElsPty => ({
        id: `pty-sim-${seed}`,
        pid: paneShellPid,
        isAlive: () => true,
        write: () => {},
        renderScreen: async () => `screen-seed-${seed}\n`,
        onExit: () => {},
        kill: () => {},
      }),
    });
    if (!('server' in started)) {
      return { ok: false, reason: 'els-server-start-failed', diff: started.message };
    }
    closeServer = started.close;
    const opened = started.core.newPane({ ws: `WS-${seed}`, cwd: stateRoot, command: ['sh'] });
    const pane = (JSON.parse(opened.message) as { pane: string }).pane;
    const sockPath = elsSocketPath(stateRoot);

    activePid = humanPid;
    activePidfdPid = undefined;
    const humanRead = await sendReq(sockPath, { op: 'read', pane });
    activePid = freshHumanPid;
    activePidfdPid = freshHumanPid;
    const freshHumanAttach = await sendReq(sockPath, { op: 'attach', pane, cols: 80, rows: 24 }) as ElsResult & { type?: string; screen?: string };
    activePid = freshHumanPid;
    activePidfdPid = undefined;
    const reusedPidDenied = await sendReq(sockPath, { op: 'attach', pane, cols: 80, rows: 24 });
    const stampBeforeClockStep = readLinuxProcessStartStamp(humanPid, { procRoot, policy });
    writeFileSync(join(procRoot, 'stat'), `cpu  0 0 0 0\nbtime ${1_700_005_000 + seed}\n`);
    const stampAfterClockStep = readLinuxProcessStartStamp(humanPid, { procRoot, policy });

    activePid = handPid;
    activePidfdPid = undefined;
    const paneDenied = await sendReq(sockPath, { op: 'read', pane });
    activePid = daemonPid;
    const daemonDenied = await sendReq(sockPath, { op: 'attach', pane, cols: 80, rows: 24 });
    activePid = zombiePid;
    const zombieDenied = await sendReq(sockPath, { op: 'attach', pane, cols: 80, rows: 24 });
    rmSync(join(bootIdDir, 'boot_id'));
    activePid = humanPid;
    const unreadableProcDenied = await sendReq(sockPath, { op: 'attach', pane, cols: 80, rows: 24 });

    const checks = {
      platformLinuxSupported: peerIdentitySupported('linux'),
      soPeerCredDecoded: cred?.pid === humanPid && cred?.uid === 1000,
      humanReadAllowed: humanRead.exitCode === 0 && humanRead.message.includes(`screen-seed-${seed}`),
      freshHumanAttachAllowed: freshHumanAttach.type === 'frame' && Boolean(freshHumanAttach.screen?.includes(`screen-seed-${seed}`)),
      reusedSameTickPidRefused: reusedPidDenied.exitCode === 1,
      stampImmuneToClockStep: Boolean(stampBeforeClockStep) && stampBeforeClockStep === stampAfterClockStep,
      paneDescendantRefused: paneDenied.exitCode === 1 && paneDenied.message.includes('pane credential required'),
      daemonAttachRefused: daemonDenied.exitCode === 1,
      zombieAttachRefused: zombieDenied.exitCode === 1,
      unreadableProcRefused: unreadableProcDenied.exitCode === 1,
    };

    if (!Object.values(checks).every(Boolean)) {
      return { ok: false, reason: 'linux-peer-cred-sim-failed', diff: JSON.stringify(checks) };
    }

    ctx.recorder.event('sup:fu-els-linux-peer-cred', {
      seed,
      humanPid,
      freshHumanPid,
      paneDenied: paneDenied.exitCode,
      daemonDenied: daemonDenied.exitCode,
    });
    return { ok: true };
  } finally {
    if (closeServer) await closeServer();
    rmSync(procRoot, { recursive: true, force: true });
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-FU-ELS-LINUX-PEER-CRED',
    title: 'FU-ELS-LINUX-PEER-CRED: Linux SO_PEERCRED/SO_PEERPIDFD & live els/server /proc ancestry verification',
    run: runLinuxPeerCredSim,
  },
];
