// SIM-WORLD supervisors · ELS-CLAUDE-OP-PANE-PROOF (0.4.3 P0 · TC)
// Proves Claude OP (outside any els pane) executes close-tab, rename, and input-line over the real els socket
// with OP parity via proxy grant OR control-allow CLAUDE-OP principal, while unverified stale-token callers remain refused.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { requestEls } from '../../../els/client.js';
import type { ElsPty } from '../../../els/core.js';
import { captureLinuxPaneTokenHolder, createLinuxSocketPeerCredDeps } from '../../../els/linux-pane-token-proof.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from '../../../els/server-auth.js';
import { elsSocketPath, elsSocketPathProblem, startElsServer, type MasterPeerVerifier } from '../../../els/server.js';
import { shortSocketDir, SIM_WORLD_UNIX_SOCKET_DIR_PREFIX } from '../../world.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

/** Creates a sandbox-reachable, length-safe Unix socket directory for both inline tests and `simkit` runs. */
export function simSocketDir(universeRoot: string, label: string): { readonly dir: string; close(): void } {
  if (process.platform !== 'darwin') return shortSocketDir(universeRoot, label);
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

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const askRaw = (root: string, request: object, authLine?: object): Promise<{ exitCode: number; message: string }> =>
  new Promise((resolve, reject) => {
    const socket = createConnection(elsSocketPath(root));
    let data = '';
    socket.on('connect', () => {
      if (authLine) socket.write(`${JSON.stringify(authLine)}\n`);
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on('data', (chunk) => { data += chunk.toString(); });
    socket.on('end', () => resolve(JSON.parse(data.split('\n').filter(Boolean).pop()!) as { exitCode: number; message: string }));
    socket.on('error', reject);
  });

async function runCase(root: string, opts: { master: MasterPeerVerifier; controlAllow?: unknown; seatLookup?: () => { seat: string; pane: string } }) {
  mkdirSync(dirname(elsSocketPath(root)), { recursive: true });
  if (opts.controlAllow) {
    writeFileSync(join(dirname(elsSocketPath(root)), 'control-allow.json'), JSON.stringify(opts.controlAllow));
  }
  let n = 0;
  const fake = (env: Readonly<Record<string, string>>): ElsPty => {
    void env[AUTH_PANE_TOKEN_ENV];
    n += 1;
    return { id: `pty_${n}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {} };
  };
  const srv = await startElsServer({
    stateRoot: root,
    spawn: (_c, _w, _t, env) => fake(env),
    claudeOpMasterPeer: opts.master,
    ...(opts.seatLookup ? { seatLookup: opts.seatLookup } : {}),
  });
  if ('exitCode' in srv) throw new Error(srv.message);
  try {
    const created = await askRaw(root, { op: 'new', ws: 'HQ', cwd: '/tmp', command: ['sh'], title: 'ScratchTab' });
    if (created.exitCode !== 0) throw new Error(`new failed: ${created.message}`);
    const ls = JSON.parse((await askRaw(root, { op: 'ls' })).message) as { tabs: Array<{ id: string }>; panes: Array<{ pane: string }> };
    const tabId = ls.tabs[0]!.id;
    const paneId = ls.panes[0]!.pane;
    const stale = { op: 'auth', token: 'a'.repeat(48) };
    const rename = await askRaw(root, { op: 'rename', kind: 'tab', id: tabId, name: 'Renamed' }, stale);
    const input = await askRaw(root, { op: 'input-line', pane: paneId, text: 'echo hi', from: 'CLAUDE-OP' }, stale);
    const close = await askRaw(root, { op: 'close-tab', tab: tabId }, stale);
    return { rename, input, close };
  } finally {
    await srv.close();
  }
}

export interface LinuxPaneTokenExerciseResult {
  readonly ok: boolean;
  readonly actual: {
    readonly allowedExit: number;
    readonly reusedExit: number;
    readonly reusedDenied: boolean;
    readonly outsiderExit: number;
    readonly outsiderDenied: boolean;
    readonly writes: readonly string[];
  };
  readonly expected: {
    readonly allowedExit: number;
    readonly reusedExit: number;
    readonly reusedDenied: boolean;
    readonly outsiderExit: number;
    readonly outsiderDenied: boolean;
    readonly writes: readonly string[];
  };
  readonly reason?: string;
}

/**
 * Exercises synthetic Linux `SO_PEERCRED` peer credentials and `/proc/<pid>/stat` process-start events
 * against a live `startElsServer`: descendant holder writes pass, while reused PIDs and outsiders fail.
 */
export async function exerciseLinuxPaneTokenProof(opts: {
  readonly universeRoot: string;
  readonly socketDir: string;
  readonly seed: number;
  readonly paneTitle: string;
}): Promise<LinuxPaneTokenExerciseResult> {
  const procRoot = join(opts.universeRoot, `proc-lx-proof-${opts.seed}`);
  const proc = { procRoot };
  const bootId = join(procRoot, 'sys', 'kernel', 'random', 'boot_id');
  mkdirSync(dirname(bootId), { recursive: true });
  writeFileSync(bootId, '33333333-4444-5555-6666-777777777777\n');
  writeFileSync(join(procRoot, 'uptime'), '240.00 240.00\n');

  const writeProc = (pid: number, ppid: number, session: number, ticks: number) => {
    const dir = join(procRoot, String(pid));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'stat'),
      `${pid} (sh) S ${ppid} ${session} ${session} 34817 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${ticks} 1000000 100\n`,
    );
    writeFileSync(join(dir, 'status'), 'Name:\tsh\nUid:\t1000\t1000\t1000\t1000\n');
  };

  const basePid = 840000 + opts.seed * 10;
  const holderPid = basePid + 1;
  const childPid = basePid + 2;
  const outsiderPid = basePid + 3;
  writeProc(holderPid, 1, holderPid, 100);
  writeProc(childPid, holderPid, holderPid, 200);
  writeProc(outsiderPid, 1, outsiderPid, 300);

  const generation = `sim-lx-gen-${opts.seed}`;
  const holder = captureLinuxPaneTokenHolder({ pane: opts.paneTitle, pid: holderPid, generation, proc });
  if (!holder) {
    const empty = { allowedExit: -1, reusedExit: -1, reusedDenied: false, outsiderExit: -1, outsiderDenied: false, writes: [] };
    return { ok: false, actual: empty, expected: { ...empty, allowedExit: 0, reusedExit: 1, reusedDenied: true, outsiderExit: 1, outsiderDenied: true, writes: ['linux-proof-ok'] }, reason: 'holder-capture-failed' };
  }

  mkdirSync(dirname(elsSocketPath(opts.socketDir)), { recursive: true });
  const prevOwner = process.env[AUTH_OWNER_TOKEN_ENV];
  const prevPane = process.env[AUTH_PANE_TOKEN_ENV];
  let closeServer: (() => Promise<void>) | undefined;
  try {
    let activePeer: number | undefined = childPid;
    let mintedToken: string | undefined;
    const writes: string[] = [];
    const srv = await startElsServer({
      stateRoot: opts.socketDir,
      stall: false,
      mailWake: false,
      seatLookup: async () => undefined,
      claudeOpMasterPeer: () => undefined,
      peerCredDeps: createLinuxSocketPeerCredDeps({
        proc,
        socketReader: (_fd, _level, _opt, out) => {
          if (activePeer === undefined) return { rc: -1, len: 0 };
          out.set([activePeer, 1000, 1000]);
          return { rc: 0, len: 12 };
        },
      }),
      spawn: (_cmd, _cwd, _title, env) => {
        mintedToken = env[AUTH_PANE_TOKEN_ENV];
        return {
          id: `pty-lx-${opts.seed}`,
          pid: holderPid,
          processBinding: { pid: holderPid, start: holder.start, generation },
          isAlive: () => true,
          write: (bytes) => { writes.push(bytes); },
          renderScreen: async () => '',
          onExit: () => {},
          kill: () => {},
        };
      },
    });
    if ('exitCode' in srv) throw new Error(`linux proof server start failed: ${srv.message}`);
    closeServer = srv.close;

    const opened = srv.core.newPane({ ws: 'sim', cwd: opts.universeRoot, command: ['sh'], parent: { kind: 'op' } });
    if (opened.exitCode !== 0 || !mintedToken) throw new Error(`linux proof newPane failed: ${opened.message}`);
    const { pane } = JSON.parse(opened.message) as { pane: string };
    process.env[AUTH_PANE_TOKEN_ENV] = mintedToken;

    const allowed = await requestEls(elsSocketPath(opts.socketDir), { op: 'input', pane, bytes: 'linux-proof-ok' }, 2_000);

    // Recycle holder PID with a newer /proc start timestamp and test both reused-holder and outsider PIDs.
    writeProc(holderPid, 1, holderPid, 9999);
    activePeer = holderPid;
    const reused = await requestEls(elsSocketPath(opts.socketDir), { op: 'input', pane, bytes: 'reused-pid' }, 2_000);
    activePeer = outsiderPid;
    const outsider = await requestEls(elsSocketPath(opts.socketDir), { op: 'input', pane, bytes: 'outsider-pid' }, 2_000);

    const isDenied = (msg: string) => msg === 'auth: outsider' || msg.includes('pane token could not be proven');
    const actual = {
      allowedExit: allowed.exitCode,
      reusedExit: reused.exitCode,
      reusedDenied: isDenied(reused.message),
      outsiderExit: outsider.exitCode,
      outsiderDenied: isDenied(outsider.message),
      writes,
    };
    const expected = {
      allowedExit: 0,
      reusedExit: 1,
      reusedDenied: true,
      outsiderExit: 1,
      outsiderDenied: true,
      writes: ['linux-proof-ok'],
    };
    return { ok: isDeepStrictEqual(actual, expected), actual, expected };
  } finally {
    try { await closeServer?.(); } finally {
      if (prevOwner === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV];
      else process.env[AUTH_OWNER_TOKEN_ENV] = prevOwner;
      if (prevPane === undefined) delete process.env[AUTH_PANE_TOKEN_ENV];
      else process.env[AUTH_PANE_TOKEN_ENV] = prevPane;
    }
  }
}

async function sceneElsClaudeOpPaneProof(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const sock = simSocketDir(ctx.universeRoot, `cop-s${seed}`);
  const base = sock.dir;
  try {
    // 1. Proxy grant proof (even with externalLookup reporting OP seat)
    const r1 = await runCase(join(base, 'g'), {
      master: () => ({ grantId: `grant-seed-${seed}`, live: () => true }),
      seatLookup: () => ({ seat: 'OP', pane: 'pn-ext' }),
    });
    if (r1.rename.exitCode !== 0 || r1.input.exitCode !== 0 || r1.close.exitCode !== 0) {
      return fail('proxy-proof-failed', `seed ${seed}: ${JSON.stringify(r1)}`);
    }

    // 2. control-allow explicit CLAUDE-OP principal proof
    const r2 = await runCase(join(base, 'a'), {
      master: () => undefined,
      controlAllow: { rules: [{ principal: 'CLAUDE-OP', workspace: '*', pane: '*', actions: ['close', 'input', 'rename'] }] },
    });
    if (r2.rename.exitCode !== 0 || r2.input.exitCode !== 0 || r2.close.exitCode !== 0) {
      return fail('control-allow-proof-failed', `seed ${seed}: ${JSON.stringify(r2)}`);
    }

    // 3. Unverified stale-token caller stays refused on close-tab
    const r3 = await runCase(join(base, 'u'), { master: () => undefined });
    if (r3.close.exitCode !== 1 || !r3.close.message.includes('could not be proven')) {
      return fail('unverified-not-refused', `seed ${seed}: ${JSON.stringify(r3.close)}`);
    }

    // 4. Synthetic Linux SO_PEERCRED peer-credential and /proc process-start event proof (ELS-LINUX-PANE-TOKEN-PROOF-3)
    const r4 = await exerciseLinuxPaneTokenProof({
      universeRoot: join(base, 'lx-u'),
      socketDir: join(base, 'lx'),
      seed,
      paneTitle: `p-cop-lx-${seed}`,
    });
    if (!r4.ok) {
      return fail('linux-peer-cred-proof-failed', `seed ${seed}: ${JSON.stringify(r4.actual)}`);
    }

    ctx.recorder.event('sup:els-claude-op-pane-proof', {
      seed,
      proxyOk: true,
      allowOk: true,
      unverifiedRefused: true,
      linuxPeerCredOk: true,
      linuxReusedPidRefused: true,
      linuxOutsiderRefused: true,
    });
    return { ok: true };
  } finally {
    sock.close();
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-CLAUDE-OP-PANE-PROOF',
    title: 'ELS-CLAUDE-OP-PANE-PROOF: Claude OP proves OP-equal close-tab/rename/input via proxy grant or control-allow CLAUDE-OP while unverified stays refused',
    run: sceneElsClaudeOpPaneProof,
  },
];
