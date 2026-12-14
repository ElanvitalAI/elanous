// RAIL-ELS-RESTART-KILLS-SEATS — verify rail els server restart preserves MK, UX, TC, OP seat and hand pane PIDs with zero exits.
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { join, resolve } from 'node:path';
import { requestEls } from '../../../els/client.js';
import { createHolderScope } from '../../../els/holder-cgroup.js';
import { elsSocketPath } from '../../../els/server.js';
import type { SimWorldScenario } from '../types.js';

type LsPane = {
  readonly pane: string;
  readonly ws: string;
  readonly title: string;
  readonly seat: string | null;
  readonly pid?: number;
  readonly ptyId: string;
  readonly state: string;
};

const EXPECTED_TARGETS = [
  { ws: 'MK', title: 'MK', uniqueSeat: 'MK' },
  { ws: 'UX', title: 'UX', uniqueSeat: 'UX' },
  { ws: 'TC', title: 'TC', uniqueSeat: 'TC' },
  { ws: 'OP', title: 'OP', uniqueSeat: 'OP' },
  { ws: 'HND', title: 'HAND-1', uniqueSeat: 'HAND-1' },
] as const;

const EXPECTED_SEAT_NAMES = ['MK', 'UX', 'TC', 'OP', 'HAND-1'] as const;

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

async function queryElsLs(socket: string): Promise<readonly LsPane[]> {
  const res = await requestEls(socket, { op: 'ls' });
  if (res.exitCode !== 0) throw new Error(`els ls failed: ${res.message}`);
  const parsed = JSON.parse(res.message) as { panes?: LsPane[] };
  return parsed.panes ?? [];
}

async function waitForLivePanes(socket: string, expectedNames: readonly string[], timeoutMs = 5_000): Promise<readonly LsPane[]> {
  const deadline = Date.now() + timeoutMs;
  let last = await queryElsLs(socket);
  while (Date.now() < deadline) {
    const ready = last.length === expectedNames.length && expectedNames.every((name) => {
      const p = last.find((row) => row.seat === name || row.title === name);
      return p !== undefined && Number.isInteger(p.pid) && (p.pid ?? 0) > 0 && p.state !== 'exited';
    });
    if (ready) return last;
    await new Promise((r) => setTimeout(r, 50));
    last = await queryElsLs(socket);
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-ELS-RESTART-KILLS-SEATS',
    title: 'Rail els server restart preserves MK, UX, TC, OP seat and hand pane PIDs with zero exits',
    async run(ctx) {
      const t0 = Date.now();
      const repoRoot = process.cwd();
      // Keep Unix socket path under 104 bytes while remaining strictly inside ctx.universeRoot.
      const dirFd = process.platform === 'linux' ? openSync(ctx.universeRoot, 'r') : -1;
      const base = dirFd >= 0 ? `/proc/${process.pid}/fd/${dirFd}/els-rail` : join(ctx.universeRoot, 'els-rail');
      const stateRoot = join(base, 'state');
      mkdirSync(stateRoot, { recursive: true });
      const socket = elsSocketPath(stateRoot);

      let firstServer: ChildProcess | undefined;
      let secondServer: ChildProcess | undefined;

      try {
        ctx.recorder.step('start-initial-els');
        firstServer = await spawnElsProcess(stateRoot, repoRoot);

        const setSeat = await requestEls(socket, { op: 'seat-set', seat: 'OP' });
        if (setSeat.exitCode !== 0) {
          return { ok: false, reason: 'seat-set failed', diff: setSeat.message };
        }

        ctx.recorder.step('open-seats-and-hand');
        for (const target of EXPECTED_TARGETS) {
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
          if (created.exitCode !== 0) {
            return { ok: false, reason: 'pane spawn failed', diff: `${target.uniqueSeat}: ${created.message}` };
          }
        }

        // Verify Linux systemd holder scopes are placed in transient scopes outside the els service cgroup.
        const holderScope = createHolderScope({
          platform: 'linux',
          readCgroup: () => '0::/user.slice/user-1000.slice/user@1000.service/app.slice/dev.elanous.els.service\n',
          run: () => ({ code: 0, output: '' }),
          warn: () => {},
          suffix: () => 'sim01',
        });
        const scopePrefixes = EXPECTED_TARGETS.map((t) => holderScope.prefix(t.uniqueSeat));
        if (!scopePrefixes.every((argv) => argv[0] === 'systemd-run' && argv.some((a) => a.startsWith('--unit=els-holder-') && a.endsWith('.scope') === false))) {
          return { ok: false, reason: 'holder scope missing', diff: `unexpected holder scopes: ${JSON.stringify(scopePrefixes)}` };
        }

        const beforePanes = await waitForLivePanes(socket, EXPECTED_SEAT_NAMES);
        ctx.recorder.event('els.restart.before', {
          count: beforePanes.length,
          panes: beforePanes.map((p) => ({ seat: p.seat, title: p.title, pid: p.pid, ptyId: p.ptyId, state: p.state })),
        });

        if (beforePanes.length !== 5) {
          return { ok: false, reason: 'unexpected pane count before restart', diff: `expected 5 panes; got ${beforePanes.length}` };
        }

        const beforeBySeat = new Map<string, LsPane>();
        for (const name of EXPECTED_SEAT_NAMES) {
          const found = beforePanes.find((p) => p.seat === name || p.title === name);
          if (!found || !Number.isInteger(found.pid) || (found.pid ?? 0) <= 0 || found.state === 'exited') {
            return {
              ok: false,
              reason: 'seat pane not live before restart',
              diff: `missing or unlive pane ${name} before restart: ${JSON.stringify(found ?? null)}`,
            };
          }
          beforeBySeat.set(name, found);
        }

        ctx.recorder.step('rail-els-restart');
        const stopCode = await stopElsProcess(firstServer);
        firstServer = undefined;
        if (stopCode !== 0) {
          return { ok: false, reason: 'initial els server did not exit cleanly', diff: `exitCode=${String(stopCode)}` };
        }

        secondServer = await spawnElsProcess(stateRoot, repoRoot);
        await new Promise((r) => setTimeout(r, 350));

        const afterPanes = await queryElsLs(socket);
        const exitedAfter = afterPanes.filter((p) => p.state === 'exited');
        ctx.recorder.event('els.restart.after', {
          count: afterPanes.length,
          exited: exitedAfter.length,
          panes: afterPanes.map((p) => ({ seat: p.seat, title: p.title, pid: p.pid, ptyId: p.ptyId, state: p.state })),
        });

        if (afterPanes.length !== 5) {
          return { ok: false, reason: 'pane count changed after restart', diff: `expected 5 panes; got ${afterPanes.length}` };
        }
        if (exitedAfter.length !== 0) {
          return {
            ok: false,
            reason: 'seat or hand pane exited during restart',
            diff: `expected 0 exited panes; got ${exitedAfter.length} (${exitedAfter.map((p) => p.seat ?? p.title).join(',')})`,
          };
        }

        for (const name of EXPECTED_SEAT_NAMES) {
          const before = beforeBySeat.get(name)!;
          const after = afterPanes.find((p) => p.seat === name || p.title === name);
          if (!after) {
            return { ok: false, reason: 'pane missing after restart', diff: `${name} missing from els ls after restart` };
          }
          if (after.pid !== before.pid || !after.pid || !pidAlive(after.pid)) {
            return {
              ok: false,
              reason: 'pane PID changed or died across restart',
              diff: `${name} pid changed or dead: before=${String(before.pid)} after=${String(after.pid)}`,
            };
          }
          if (after.ptyId !== before.ptyId) {
            return {
              ok: false,
              reason: 'pane ptyId changed across restart',
              diff: `${name} ptyId changed: before=${before.ptyId} after=${after.ptyId}`,
            };
          }
          const marker = `ALIVE_AFTER_RESTART_${name}`;
          const send = await requestEls(socket, { op: 'send', pane: after.pane, text: `echo ${marker}\n` });
          if (send.exitCode !== 0) {
            return { ok: false, reason: 'reattached pane unwritable', diff: `${name} send failed: ${send.message}` };
          }
          let sawMarker = false;
          for (let attempt = 0; attempt < 15; attempt++) {
            const read = await requestEls(socket, { op: 'read', pane: after.pane });
            if (read.exitCode === 0 && read.message.includes(marker)) {
              sawMarker = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 50));
          }
          if (!sawMarker) {
            return { ok: false, reason: 'reattached pane unresponsive', diff: `${name} did not echo ${marker}` };
          }
        }

        ctx.recorder.event('simkit.metric', {
          tasks: 5,
          completed: 5,
          hints: 0,
          calls: 2,
          timeMs: Date.now() - t0,
        });

        for (const p of afterPanes) {
          await requestEls(socket, { op: 'close', pane: p.pane, confirmed: true }).catch(() => undefined);
        }
        return { ok: true };
      } finally {
        await stopElsProcess(firstServer).catch(() => undefined);
        await stopElsProcess(secondServer).catch(() => undefined);
        if (dirFd >= 0) closeSync(dirFd);
      }
    },
  },
];
