// ELS-LINUX-PANE-TOKEN-PROOF-2: Reject stale or mismatched Linux pane holders (reused PID / /proc start mismatch).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { requestEls } from './client.js';
import {
  captureLinuxPaneTokenHolder,
  createLinuxSocketPeerCredDeps,
  LINUX_PANE_TOKEN_PROOF_SCHEMA,
  proveLinuxPaneTokenWrite,
  type LinuxPaneTokenHolder,
} from './linux-pane-token-proof.js';
import type { LinuxRuntimeProcessResult } from './linux-peer-cred.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from './server-auth.js';
import { elsSocketPath, elsSocketPathProblem, startElsServer } from './server.js';

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createFakeProcRoot(): string {
  const procRoot = mkdtempSync(join(tmpdir(), 'lx-pane-proof-'));
  temps.push(procRoot);
  const bootId = join(procRoot, 'sys', 'kernel', 'random', 'boot_id');
  mkdirSync(dirname(bootId), { recursive: true });
  writeFileSync(bootId, '22222222-3333-4444-5555-666666666666\n');
  writeFileSync(join(procRoot, 'uptime'), '120.00 120.00\n');
  return procRoot;
}

function writeProcEntry(procRoot: string, pid: number, ppid: number, startTicks: number, uid = 1000): void {
  const dir = join(procRoot, String(pid));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'stat'),
    `${pid} (sh) S ${ppid} ${pid} ${pid} 34817 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${startTicks} 1000000 100\n`,
  );
  writeFileSync(join(dir, 'status'), `Name:\tsh\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
}

function makeHolder(overrides: Partial<LinuxPaneTokenHolder> = {}): LinuxPaneTokenHolder {
  return {
    pane: 'p-1',
    pid: 51001,
    start: '900:100',
    generation: 'gen-1',
    uid: 1000,
    ...overrides,
  };
}

describe('ELS-LINUX-PANE-TOKEN-PROOF-2: stale or mismatched Linux pane holders', () => {
  test('rejects a peer PID whose /proc start time differs from the recorded holder', () => {
    const procRoot = createFakeProcRoot();
    const proc = { procRoot };
    writeProcEntry(procRoot, 51001, 1, 100);
    const holder = captureLinuxPaneTokenHolder({ pane: 'p-1', pid: 51001, generation: 'gen-1', proc });
    expect(holder).toBeDefined();

    // Exact match passes before PID reuse.
    const matched = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 51001,
      peerUid: 1000,
      generation: 'gen-1',
      holder: () => holder,
      proc,
    });
    expect(matched).toEqual({
      schema: LINUX_PANE_TOKEN_PROOF_SCHEMA,
      proven: true,
      pane: 'p-1',
      peerPid: 51001,
      holderPid: 51001,
      holderStart: holder!.start,
      generation: 'gen-1',
      chain: [51001],
    });

    // Overwrite /proc/51001/stat with a newer start tick (PID reuse).
    writeProcEntry(procRoot, 51001, 1, 9999);
    const directReused = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 51001,
      peerUid: 1000,
      generation: 'gen-1',
      holder: () => holder,
      proc,
    });
    expect(directReused.proven).toBe(false);
    if (!directReused.proven) {
      expect(directReused.reason).toBe('start-mismatch');
    }

    // Even a descendant spawned by the reused holder PID is rejected with start-mismatch.
    writeProcEntry(procRoot, 51002, 51001, 10050);
    const childOfReused = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 51002,
      peerUid: 1000,
      generation: 'gen-1',
      holder: () => holder,
      proc,
    });
    expect(childOfReused.proven).toBe(false);
    if (!childOfReused.proven) {
      expect(childOfReused.reason).toBe('start-mismatch');
    }
  });

  test('rejects mid-verification PID reuse (TOCTOU start shift during re-read)', () => {
    const holder = makeHolder({ pid: 61001, start: '900:100', generation: 'gen-1', uid: 1000 });
    let reads = 0;
    const readProcess = (pid: number): LinuxRuntimeProcessResult | undefined => {
      if (pid === 61002) {
        reads++;
        return { pid: 61002, ppid: 61001, uid: 1000, start: reads === 1 ? '900:200' : '900:999', startedMs: 1_000_000, name: 'sh' };
      }
      if (pid === 61001) {
        return { pid: 61001, ppid: 1, uid: 1000, start: '900:100', startedMs: 1_000_000, name: 'sh' };
      }
      return undefined;
    };

    const verdict = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 61002,
      peerUid: 1000,
      generation: 'gen-1',
      holder: () => holder,
      readProcess,
    });
    expect(verdict.proven).toBe(false);
    if (!verdict.proven) {
      expect(verdict.reason).toBe('start-mismatch');
    }
  });

  test('rejects stale generation, mismatched pane, UID mismatch, missing/broken ancestry, and live holder drift', () => {
    const holder = makeHolder({ pid: 71001, start: '900:100', generation: 'gen-new', uid: 1000 });
    const procs = new Map<number, LinuxRuntimeProcessResult>([
      [71001, { pid: 71001, ppid: 1, uid: 1000, start: '900:100', startedMs: 1_000_000, name: 'sh' }],
      [71002, { pid: 71002, ppid: 71001, uid: 1000, start: '900:200', startedMs: 1_000_000, name: 'sh' }],
      [71003, { pid: 71003, ppid: 1, uid: 1000, start: '900:300', startedMs: 1_000_000, name: 'sh' }],
      [71004, { pid: 71004, ppid: 71004, uid: 1000, start: '900:400', startedMs: 1_000_000, name: 'sh' }],
    ]);
    const readProcess = (pid: number) => procs.get(pid);

    const badGen = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 71002,
      peerUid: 1000,
      generation: 'gen-stale',
      holder: () => holder,
      readProcess,
    });
    expect(badGen).toMatchObject({ proven: false, reason: 'generation-mismatch' });

    const badPane = proveLinuxPaneTokenWrite({
      pane: 'p-other',
      peerPid: 71002,
      peerUid: 1000,
      generation: 'gen-new',
      holder: () => holder,
      readProcess,
    });
    expect(badPane).toMatchObject({ proven: false, reason: 'pane-mismatch' });

    const badUid = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 71002,
      peerUid: 1001,
      generation: 'gen-new',
      holder: () => holder,
      readProcess,
    });
    expect(badUid).toMatchObject({ proven: false, reason: 'uid-mismatch' });

    const outsider = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 71003,
      peerUid: 1000,
      generation: 'gen-new',
      holder: () => holder,
      readProcess,
    });
    expect(outsider).toMatchObject({ proven: false, reason: 'ancestry-broken' });

    const cyclic = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 71004,
      peerUid: 1000,
      generation: 'gen-new',
      holder: () => holder,
      readProcess,
    });
    expect(cyclic).toMatchObject({ proven: false, reason: 'ancestry-broken' });

    const missingProc = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 79999,
      peerUid: 1000,
      generation: 'gen-new',
      holder: () => holder,
      readProcess,
    });
    expect(missingProc).toMatchObject({ proven: false, reason: 'proc-unreadable' });

    let holderCalls = 0;
    const drifted = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: 71001,
      peerUid: 1000,
      generation: 'gen-new',
      holder: () => (++holderCalls === 1 ? holder : { ...holder, start: '900:999' }),
      readProcess,
    });
    expect(drifted).toMatchObject({ proven: false, reason: 'generation-mismatch' });

    const missingCred = proveLinuxPaneTokenWrite({
      pane: 'p-1',
      peerPid: undefined,
      holder: () => holder,
      readProcess,
    });
    expect(missingCred).toMatchObject({ proven: false, reason: 'missing-peer-cred' });
  });

  test('els server denies pane write when socket peer PID is reused with a different /proc start time', async () => {
    const procRoot = createFakeProcRoot();
    const proc = { procRoot };
    const holderPid = 81001;
    writeProcEntry(procRoot, holderPid, 1, 100);
    const holder = captureLinuxPaneTokenHolder({ pane: 'p-live', pid: holderPid, generation: 'gen-live', proc });
    expect(holder).toBeDefined();

    let socketRoot = mkdtempSync(join(tmpdir(), 'lx-srv-'));
    if (elsSocketPathProblem(elsSocketPath(socketRoot))) {
      rmSync(socketRoot, { recursive: true, force: true });
      socketRoot = mkdtempSync('/tmp/els-lx2-');
    }
    temps.push(socketRoot);

    const prevOwner = process.env[AUTH_OWNER_TOKEN_ENV];
    const prevPane = process.env[AUTH_PANE_TOKEN_ENV];
    let mintedToken: string | undefined;
    const writes: string[] = [];

    const running = await startElsServer({
      stateRoot: socketRoot,
      stall: false,
      mailWake: false,
      seatLookup: async () => undefined,
      claudeOpMasterPeer: () => undefined,
      peerCredDeps: createLinuxSocketPeerCredDeps({
        proc,
        socketReader: (_fd, _level, _opt, out) => {
          out.set([holderPid, 1000, 1000]);
          return { rc: 0, len: 12 };
        },
      }),
      spawn: (_cmd, _cwd, _title, env) => {
        mintedToken = env[AUTH_PANE_TOKEN_ENV];
        return {
          id: 'pty-lx2',
          pid: holderPid,
          processBinding: { pid: holderPid, start: holder!.start, generation: 'gen-live' },
          isAlive: () => true,
          write: (bytes) => { writes.push(bytes); },
          renderScreen: async () => '',
          onExit: () => {},
          kill: () => {},
        };
      },
    });
    if ('exitCode' in running) throw new Error(`server failed to start: ${running.message}`);

    try {
      const opened = running.core.newPane({ ws: 'test', cwd: procRoot, command: ['sh'], parent: { kind: 'op' } });
      expect(opened.exitCode).toBe(0);
      const { pane } = JSON.parse(opened.message) as { pane: string };
      process.env[AUTH_PANE_TOKEN_ENV] = mintedToken!;

      const okRes = await requestEls(elsSocketPath(socketRoot), { op: 'input', pane, bytes: 'first-ok' }, 2_000);
      expect(okRes.exitCode).toBe(0);

      // Reused PID changes /proc/<pid>/stat start time -> server must refuse the write (auth: outsider).
      writeProcEntry(procRoot, holderPid, 1, 8888);
      const rejectedRes = await requestEls(elsSocketPath(socketRoot), { op: 'input', pane, bytes: 'reused-bad' }, 2_000);
      expect(rejectedRes.exitCode).toBe(1);
      expect(rejectedRes.message).toMatch(/^(?:auth: outsider|.*pane token could not be proven)/);
      expect(writes).toEqual(['first-ok']);
    } finally {
      try {
        await running.close();
      } finally {
        if (prevOwner === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV];
        else process.env[AUTH_OWNER_TOKEN_ENV] = prevOwner;
        if (prevPane === undefined) delete process.env[AUTH_PANE_TOKEN_ENV];
        else process.env[AUTH_PANE_TOKEN_ENV] = prevPane;
      }
    }
  });
});
