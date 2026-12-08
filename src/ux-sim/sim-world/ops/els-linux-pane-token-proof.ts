import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { shortSocketDir, SIM_WORLD_UNIX_SOCKET_DIR_PREFIX } from '../../world.js';
import type { SimWorldScenario } from '../types.js';
import { requestEls } from '../../../els/client.js';
import { readLinuxProcessIdentity, readLinuxProcessStartStamp, readLinuxSoPeerCred } from '../../../els/linux-peer-cred.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from '../../../els/server-auth.js';
import { elsSocketPath, elsSocketPathProblem, startElsServer } from '../../../els/server.js';

const shell = 810001;
const child = 810002;
const outsider = 810003;

function darwinSocketDir() {
  // The sandbox profile permits socket directories directly under the outer temp root.
  const hostTmp = process.env.ELANOUS_SIMKIT_RUN_ID ? join(tmpdir(), '../../..') : tmpdir();
  const dir = mkdtempSync(join(hostTmp, SIM_WORLD_UNIX_SOCKET_DIR_PREFIX));
  let alias: string | undefined;
  const close = () => {
    if (alias) rmSync(alias, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  };
  if (!elsSocketPathProblem(elsSocketPath(dir))) return { dir, close };
  try {
    alias = mkdtempSync('/tmp/els-');
    const short = join(alias, 'u');
    symlinkSync(dir, short, 'dir');
    return { dir: short, close };
  } catch (error) {
    close();
    throw error;
  }
}

export async function exerciseLinuxPaneToken(universeRoot: string) {
  const socketDir = process.platform === 'darwin' ? darwinSocketDir() : shortSocketDir(universeRoot, 'pt');
  const stateRoot = socketDir.dir;
  const procRoot = join(universeRoot, 'proc');
  const proc = { procRoot };
  const previousOwner = process.env[AUTH_OWNER_TOKEN_ENV];
  const previousPane = process.env[AUTH_PANE_TOKEN_ENV];
  let close: (() => Promise<void>) | undefined;
  try {
    const bootId = join(procRoot, 'sys/kernel/random/boot_id');
    mkdirSync(dirname(bootId), { recursive: true });
    writeFileSync(bootId, '11111111-2222-3333-4444-555555555555\n');
    writeFileSync(join(procRoot, 'uptime'), '60.00 60.00\n');
    function stat(pid: number, ppid: number, session: number, ticks: number) {
      const path = join(procRoot, String(pid), 'stat');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${pid} (sim pane) S ${ppid} ${session} ${session} 34817 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${ticks} 1000000 100\n`);
    }
    stat(shell, 1, shell, 100);
    stat(child, shell, shell, 200);
    stat(outsider, 1, outsider, 300);

    let peer: number | undefined = child;
    let token: string | undefined;
    const writes: string[] = [];
    const shellStart = readLinuxProcessStartStamp(shell, proc);
    if (!shellStart) throw new Error('Fixture shell has no Linux start stamp');
    const running = await startElsServer({
      stateRoot,
      stall: false,
      mailWake: false,
      seatLookup: async () => undefined,
      claudeOpMasterPeer: () => undefined,
      peerCredDeps: {
        peerPid: socket => readLinuxSoPeerCred(socket, (_fd, _level, _option, out) => {
          if (peer === undefined) return { rc: -1, len: 0 };
          out.set([peer, 1000, 1000]);
          return { rc: 0, len: 12 };
        })?.pid,
        processIdentity: pid => readLinuxProcessIdentity(pid, proc),
        processStartStamp: pid => readLinuxProcessStartStamp(pid, proc),
      },
      spawn: (_command, _cwd, _title, env) => {
        token = env[AUTH_PANE_TOKEN_ENV];
        return {
          id: 'sim-pty', pid: shell,
          processBinding: { pid: shell, start: shellStart, generation: 'spawn-1' },
          isAlive: () => true,
          write: bytes => { writes.push(bytes); },
          renderScreen: async () => '',
          onExit: () => {},
          kill: () => {},
        };
      },
    });
    if ('exitCode' in running) throw new Error(running.message);
    close = running.close;
    const opened = running.core.newPane({ ws: 'sim', cwd: universeRoot, command: ['sh'], parent: { kind: 'op' } });
    if (opened.exitCode !== 0 || !token) throw new Error(`Pane did not issue a token: ${opened.message}`);
    const { pane } = JSON.parse(opened.message) as { pane: string };
    process.env[AUTH_PANE_TOKEN_ENV] = token;
    const input = (bytes: string) => requestEls(elsSocketPath(stateRoot), { op: 'input', pane, bytes }, 2_000);

    const descendant = await input('ok');
    peer = outsider;
    const copiedToken = await input('copied');
    peer = child;
    stat(shell, 1, shell, 150);
    const reusedShellPid = await input('stale');
    peer = undefined;
    const missingCredentials = await input('missing');
    const refusal = 'pane token could not be proven';
    if (descendant.exitCode !== 0) throw new Error(descendant.message);
    return {
      descendant: descendant.exitCode,
      copiedToken: copiedToken.exitCode,
      reusedShellPid: reusedShellPid.exitCode,
      missingCredentials: missingCredentials.exitCode,
      refusedByPaneProof: copiedToken.message.includes(refusal) && missingCredentials.message.includes(refusal)
        && reusedShellPid.message === 'auth: outsider',
      writes,
    };
  } finally {
    try { await close?.(); } finally {
      if (previousOwner === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV];
      else process.env[AUTH_OWNER_TOKEN_ENV] = previousOwner;
      if (previousPane === undefined) delete process.env[AUTH_PANE_TOKEN_ENV];
      else process.env[AUTH_PANE_TOKEN_ENV] = previousPane;
      socketDir.close();
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELS-LINUX-PANE-TOKEN-PROOF',
  title: 'Linux pane token authorizes its own PTY write',
  async run(ctx) {
    const actual = await exerciseLinuxPaneToken(ctx.universeRoot);
    ctx.recorder.event('els.linux-pane-token-proof', actual);
    const ok = actual.descendant === 0 && actual.copiedToken === 1 && actual.reusedShellPid === 1
      && actual.missingCredentials === 1 && actual.refusedByPaneProof
      && actual.writes.length === 1 && actual.writes[0] === 'ok';
    return ok ? { ok: true } : { ok: false, reason: 'Linux pane write authorization mismatch', diff: JSON.stringify(actual) };
  },
}];
