import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { readLinuxRuntimeProcessIdentity, readLinuxSoPeerCred } from './linux-peer-cred.js';
import { processIdentity } from './peer-seat.js';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { elsSocketPath } from './protocol.js';
import { startElsServer } from './server.js';
import type { ProcessIdentity } from './peer-seat.js';

function request(path: string, value: object): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let buffer = '';
    socket.on('error', reject);
    socket.on('connect', () => socket.write(`${JSON.stringify(value)}\n`));
    socket.on('data', data => {
      buffer += data.toString();
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      socket.destroy();
      resolve(JSON.parse(buffer.slice(0, end)));
    });
  });
}

(process.platform === 'linux' ? test : test.skip)('server captures real child socket credentials and proc ancestry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'els-real-peer-'));
  let child: ReturnType<typeof spawn> | undefined;
  let started: Awaited<ReturnType<typeof startElsServer>> | undefined;
  const observed: Array<ReturnType<typeof readLinuxSoPeerCred>> = [];
  const identities: Array<ReturnType<typeof readLinuxRuntimeProcessIdentity>> = [];
  try {
    started = await startElsServer({
      stateRoot: root, stall: false, mailWake: false,
      peerCredDeps: {
        peerPid: socket => {
          const credential = readLinuxSoPeerCred(socket);
          observed.push(credential);
          return credential?.pid;
        },
        processIdentity: pid => {
          identities.push(readLinuxRuntimeProcessIdentity(pid));
          return processIdentity(pid);
        },
      },
    });
    if (!('server' in started)) throw new Error(started.message);
    child = spawn(process.execPath, ['-e', `
      const net = require('node:net');
      const socket = net.createConnection(process.argv[1]);
      socket.on('connect', () => socket.write(JSON.stringify({op:'ping'}) + '\\n'));
      socket.on('data', () => socket.end());
      socket.on('error', () => process.exit(1));
    `, elsSocketPath(root)], { stdio: 'ignore' });
    const pid = child.pid;
    if (pid === undefined) throw new Error('Child process did not start');
    const exit = await new Promise<number | null>((resolve, reject) => {
      child!.once('error', reject);
      child!.once('exit', resolve);
    });
    expect(exit).toBe(0);
    expect(observed[0]).toEqual({ pid, uid: process.getuid!(), gid: process.getgid!() });
    expect(identities[0]).toMatchObject({ pid, ppid: process.pid, uid: process.getuid!() });
  } finally {
    child?.kill();
    if (started && 'server' in started) await started.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('socket peer PID reaches ancestry checks and missing credentials or proc records deny attach', async () => {
  const root = mkdtempSync(join(tmpdir(), 'els-peer-path-'));
  const identity = (pid: number, ppid: number): ProcessIdentity => ({ pid, ppid, session: 100, tty: 7, start: `${pid}:1`, startedMs: 1 });
  const nodes = new Map([[300, identity(300, 200)], [200, identity(200, 100)], [100, identity(100, 1)]]);
  let peer: number | undefined = 300;
  const lookedUp: number[] = [];
  const started = await startElsServer({
    stateRoot: root, stall: false, mailWake: false,
    seatLookup: () => undefined,
    peerCredDeps: {
      peerPid: () => peer,
      processIdentity: pid => {
        if (pid === undefined) return undefined;
        lookedUp.push(pid);
        return nodes.get(pid);
      },
    },
    spawn: () => ({ id: 'fixture-pty', pid: 400, isAlive: () => true, write: () => {}, renderScreen: async () => 'peer ancestry fixture\n', onExit: () => {}, kill: () => {} }),
  });
  try {
    if (!('server' in started)) throw new Error(started.message);
    const opened = started.core.newPane({ ws: 'WS', cwd: root, command: ['sh'] });
    expect(opened.exitCode).toBe(0);
    const pane = (JSON.parse(opened.message) as { pane: string }).pane;
    const path = elsSocketPath(root);
    const ok = await request(path, { op: 'attach', pane, cols: 80, rows: 24 });
    expect(ok.type).toBe('frame');
    expect(ok.screen).toContain('peer ancestry fixture');
    expect(lookedUp).toContain(300);
    expect(lookedUp).toContain(200);
    expect(lookedUp).toContain(100);
    peer = undefined;
    expect((await request(path, { op: 'attach', pane, cols: 80, rows: 24 })).exitCode).toBe(1);
    peer = 300;
    nodes.delete(200);
    expect((await request(path, { op: 'attach', pane, cols: 80, rows: 24 })).exitCode).toBe(1);
  } finally {
    if ('server' in started) await started.close();
    rmSync(root, { recursive: true, force: true });
  }
});
