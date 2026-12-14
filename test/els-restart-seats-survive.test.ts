import { afterEach, describe, expect, test } from 'bun:test';
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';
import { requestEls } from '../src/els/client.js';
import { createHolderScope, serviceUnitOfCgroup } from '../src/els/holder-cgroup.js';
import { elsSocketPath } from '../src/els/server.js';

type LsPane = {
  pane: string;
  ws: string;
  title: string;
  seat: string | null;
  pid?: number;
  ptyId: string;
  state: string;
};

const SEATS_AND_HAND = [
  { ws: 'MK', title: 'MK', uniqueSeat: 'MK' },
  { ws: 'UX', title: 'UX', uniqueSeat: 'UX' },
  { ws: 'TC', title: 'TC', uniqueSeat: 'TC' },
  { ws: 'OP', title: 'OP', uniqueSeat: 'OP' },
  { ws: 'HND', title: 'HAND-1', uniqueSeat: 'HAND-1' },
] as const;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function spawnElsProcess(stateRoot: string, repoRoot: string): Promise<ChildProcess> {
  const serverEntry = resolve(repoRoot, 'src/els/server.ts');
  const script = `
    import { startElsServer } from ${JSON.stringify(serverEntry)};
    const started = await startElsServer({ stateRoot: ${JSON.stringify(stateRoot)}, stall: false, mailWake: false });
    if ('exitCode' in started) { console.error(started.message); process.exit(started.exitCode || 1); }
    process.stdout.write('ELS_READY\\n');
    const stop = () => { void started.close().then(() => process.exit(0)); };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  `;
  return new Promise((resolveReady, rejectReady) => {
    const child = spawn(process.execPath, ['-e', script], {
      cwd: repoRoot,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      rejectReady(new Error(`els server start timeout: ${err}`));
    }, 15_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (!settled && out.includes('ELS_READY')) {
        settled = true;
        clearTimeout(timer);
        resolveReady(child);
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => { err += chunk.toString('utf8'); });
    child.once('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectReady(new Error(`els server exited early (${String(code)}): ${err}`));
      }
    });
  });
}

async function stopElsProcess(child: ChildProcess | undefined): Promise<number | null> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return child?.exitCode ?? null;
  return new Promise((resolveExit) => {
    const killTimer = setTimeout(() => { child.kill('SIGKILL'); }, 8_000);
    child.once('exit', (code) => {
      clearTimeout(killTimer);
      resolveExit(code);
    });
    child.kill('SIGTERM');
  });
}

async function elsLs(socket: string): Promise<LsPane[]> {
  const res = await requestEls(socket, { op: 'ls' });
  expect(res.exitCode).toBe(0);
  return (JSON.parse(res.message) as { panes: LsPane[] }).panes;
}

async function waitForLivePanes(socket: string, expectedNames: readonly string[], timeoutMs = 5_000): Promise<LsPane[]> {
  const deadline = Date.now() + timeoutMs;
  let last = await elsLs(socket);
  while (Date.now() < deadline) {
    const ready = last.length === expectedNames.length && expectedNames.every((name) => {
      const p = last.find((row) => row.seat === name || row.title === name);
      return p !== undefined && Number.isInteger(p.pid) && (p.pid ?? 0) > 0 && p.state !== 'exited';
    });
    if (ready) return last;
    await new Promise((r) => setTimeout(r, 50));
    last = await elsLs(socket);
  }
  return last;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('RAIL-ELS-RESTART-KILLS-SEATS', () => {
  test('rail els restart keeps MK, UX, TC, OP seat and hand pane PIDs identical in els ls with zero exited panes', async () => {
    const repoRoot = process.cwd();
    const tmpBase = mkdtempSync('/tmp/els-rail-restart-');
    const dirFd = process.platform === 'linux' ? openSync(tmpBase, 'r') : -1;
    const base = dirFd >= 0 ? `/proc/${process.pid}/fd/${dirFd}` : tmpBase;
    const stateRoot = join(base, 'state');
    mkdirSync(stateRoot, { recursive: true });
    const socket = elsSocketPath(stateRoot);

    let server1: ChildProcess | undefined;
    let server2: ChildProcess | undefined;

    cleanups.push(async () => {
      try {
        const panes = await elsLs(socket).catch(() => [] as LsPane[]);
        for (const p of panes) await requestEls(socket, { op: 'close', pane: p.pane, confirmed: true }).catch(() => undefined);
      } finally {
        await stopElsProcess(server1);
        await stopElsProcess(server2);
        if (dirFd >= 0) closeSync(dirFd);
        rmSync(tmpBase, { recursive: true, force: true });
      }
    });

    server1 = await spawnElsProcess(stateRoot, repoRoot);
    const setSeat = await requestEls(socket, { op: 'seat-set', seat: 'OP' });
    expect(setSeat.exitCode).toBe(0);

    for (const target of SEATS_AND_HAND) {
      const cwd = join(base, 'seats', target.uniqueSeat);
      mkdirSync(cwd, { recursive: true });
      const created = await requestEls(socket, {
        op: 'new',
        ws: target.ws,
        cwd,
        command: ['/bin/sh'],
        title: target.title,
        uniqueSeat: target.uniqueSeat,
      });
      expect(created.exitCode).toBe(0);
    }

    const before = await waitForLivePanes(socket, ['MK', 'UX', 'TC', 'OP', 'HAND-1']);
    expect(before.length).toBe(5);
    expect(before.filter((p) => p.state === 'exited').length).toBe(0);

    const beforePids = new Map<string, { pid: number; ptyId: string }>();
    for (const name of ['MK', 'UX', 'TC', 'OP', 'HAND-1']) {
      const pane = before.find((p) => p.seat === name || p.title === name);
      expect(pane).toBeDefined();
      expect(pane!.pid).toBeGreaterThan(0);
      expect(pane!.state).not.toBe('exited');
      beforePids.set(name, { pid: pane!.pid!, ptyId: pane!.ptyId });
    }

    const exitCode = await stopElsProcess(server1);
    server1 = undefined;
    expect(exitCode).toBe(0);

    server2 = await spawnElsProcess(stateRoot, repoRoot);
    await new Promise((r) => setTimeout(r, 350));

    const after = await elsLs(socket);
    expect(after.length).toBe(5);
    expect(after.filter((p) => p.state === 'exited').length).toBe(0);

    for (const name of ['MK', 'UX', 'TC', 'OP', 'HAND-1']) {
      const expected = beforePids.get(name)!;
      const pane = after.find((p) => p.seat === name || p.title === name);
      expect(pane).toBeDefined();
      expect(pane!.state).not.toBe('exited');
      expect(pane!.pid).toBe(expected.pid);
      expect(pane!.ptyId).toBe(expected.ptyId);
      expect(pidAlive(pane!.pid!)).toBe(true);

      const marker = `SURVIVED_${name}`;
      const send = await requestEls(socket, { op: 'send', pane: pane!.pane, text: `echo ${marker}\n` });
      expect(send.exitCode).toBe(0);
      let sawMarker = false;
      for (let attempt = 0; attempt < 15; attempt++) {
        const read = await requestEls(socket, { op: 'read', pane: pane!.pane });
        if (read.exitCode === 0 && read.message.includes(marker)) {
          sawMarker = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(sawMarker).toBe(true);
    }
  }, 30_000);

  test('each seat and hand holder resolves to an isolated systemd transient scope outside dev.elanous.els.service', () => {
    const cgroup = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/dev.elanous.els.service\n';
    expect(serviceUnitOfCgroup(cgroup)).toBe('dev.elanous.els.service');
    const scope = createHolderScope({
      platform: 'linux',
      readCgroup: () => cgroup,
      run: () => ({ code: 0, output: '' }),
      warn: () => {},
      suffix: () => 'test01',
    });
    for (const target of SEATS_AND_HAND) {
      const prefix = scope.prefix(target.uniqueSeat);
      expect(prefix[0]).toBe('systemd-run');
      expect(prefix).toContain('--user');
      expect(prefix).toContain('--scope');
      const unitArg = prefix.find((arg) => arg.startsWith('--unit='));
      expect(unitArg).toBe(`--unit=els-holder-${target.uniqueSeat}-test01`);
    }
  });
});
