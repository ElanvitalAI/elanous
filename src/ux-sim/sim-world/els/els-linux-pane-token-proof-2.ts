// ELS-LINUX-PANE-TOKEN-PROOF-2 — A reused Linux PID cannot prove a pane token.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { requestEls } from '../../../els/client.js';
import {
  captureLinuxPaneTokenHolder,
  createLinuxSocketPeerCredDeps,
  proveLinuxPaneTokenWrite,
} from '../../../els/linux-pane-token-proof.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from '../../../els/server-auth.js';
import { elsSocketPath, elsSocketPathProblem, startElsServer } from '../../../els/server.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import { shortSocketDir, SIM_WORLD_UNIX_SOCKET_DIR_PREFIX } from '../../world.js';
import type { SimWorldScenario } from '../types.js';

const HOLDER_PID = 830001;
const CHILD_PID = 830002;

function simSocketDir(universeRoot: string) {
  if (process.platform !== 'darwin') return shortSocketDir(universeRoot, 'lxpt2');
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-LINUX-PANE-TOKEN-PROOF-2',
    title: 'A reused Linux PID cannot prove a pane token',
    async run(ctx) {
      const procRoot = join(ctx.universeRoot, 'proc');
      const proc = { procRoot };
      const bootId = join(procRoot, 'sys', 'kernel', 'random', 'boot_id');
      mkdirSync(dirname(bootId), { recursive: true });
      writeFileSync(bootId, '22222222-3333-4444-5555-666666666666\n');
      writeFileSync(join(procRoot, 'uptime'), '120.00 120.00\n');

      const writeProc = (pid: number, ppid: number, session: number, ticks: number) => {
        const dir = join(procRoot, String(pid));
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, 'stat'),
          `${pid} (sh) S ${ppid} ${session} ${session} 34817 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${ticks} 1000000 100\n`,
        );
        writeFileSync(join(dir, 'status'), 'Name:\tsh\nUid:\t1000\t1000\t1000\t1000\n');
      };

      writeProc(HOLDER_PID, 1, HOLDER_PID, 100);
      writeProc(CHILD_PID, HOLDER_PID, HOLDER_PID, 200);

      const holder = captureLinuxPaneTokenHolder({
        pane: 'p-sim-2',
        pid: HOLDER_PID,
        generation: 'sim-gen-2',
        proc,
      });
      if (!holder) {
        return { ok: false, reason: 'holder-capture-failed', diff: 'failed to capture Linux pane holder' };
      }

      const initialProof = proveLinuxPaneTokenWrite({
        pane: 'p-sim-2',
        peerPid: HOLDER_PID,
        peerUid: 1000,
        generation: 'sim-gen-2',
        holder: () => holder,
        proc,
      });

      const socketDir = simSocketDir(ctx.universeRoot);
      const prevOwner = process.env[AUTH_OWNER_TOKEN_ENV];
      const prevPane = process.env[AUTH_PANE_TOKEN_ENV];
      let close: (() => Promise<void>) | undefined;
      try {
        let activePeer: number | undefined = CHILD_PID;
        let mintedToken: string | undefined;
        const writes: string[] = [];

        const running = await startElsServer({
          stateRoot: socketDir.dir,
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
          spawn: (_command, _cwd, _title, env) => {
            mintedToken = env[AUTH_PANE_TOKEN_ENV];
            return {
              id: 'sim-pty-lx2',
              pid: HOLDER_PID,
              processBinding: { pid: HOLDER_PID, start: holder.start, generation: 'sim-gen-2' },
              isAlive: () => true,
              write: (bytes) => { writes.push(bytes); },
              renderScreen: async () => '',
              onExit: () => {},
              kill: () => {},
            };
          },
        });
        if ('exitCode' in running) {
          return { ok: false, reason: 'server-start-failed', diff: running.message };
        }
        close = running.close;

        const opened = running.core.newPane({ ws: 'sim', cwd: ctx.universeRoot, command: ['sh'], parent: { kind: 'op' } });
        if (opened.exitCode !== 0 || !mintedToken) {
          return { ok: false, reason: 'pane-open-failed', diff: opened.message };
        }
        const { pane } = JSON.parse(opened.message) as { pane: string };
        process.env[AUTH_PANE_TOKEN_ENV] = mintedToken;

        const allowed = await requestEls(elsSocketPath(socketDir.dir), { op: 'input', pane, bytes: 'sim-valid' }, 2_000);

        // Recycle the holder PID with a newer /proc start time -> direct & child writes must both fail.
        writeProc(HOLDER_PID, 1, HOLDER_PID, 9999);
        writeProc(CHILD_PID, HOLDER_PID, HOLDER_PID, 10050);

        const reusedDirectProof = proveLinuxPaneTokenWrite({
          pane: 'p-sim-2',
          peerPid: HOLDER_PID,
          peerUid: 1000,
          generation: 'sim-gen-2',
          holder: () => holder,
          proc,
        });
        const reusedChildProof = proveLinuxPaneTokenWrite({
          pane: 'p-sim-2',
          peerPid: CHILD_PID,
          peerUid: 1000,
          generation: 'sim-gen-2',
          holder: () => holder,
          proc,
        });

        activePeer = HOLDER_PID;
        const refusedDirect = await requestEls(elsSocketPath(socketDir.dir), { op: 'input', pane, bytes: 'sim-reused-direct' }, 2_000);
        activePeer = CHILD_PID;
        const refusedChild = await requestEls(elsSocketPath(socketDir.dir), { op: 'input', pane, bytes: 'sim-reused-child' }, 2_000);

        const isDenied = (msg: string) => msg === 'auth: outsider' || msg.includes('pane token could not be proven');
        const actual = {
          initialProven: initialProof.proven,
          reusedDirectProven: reusedDirectProof.proven,
          reusedDirectReason: reusedDirectProof.proven ? null : reusedDirectProof.reason,
          reusedChildProven: reusedChildProof.proven,
          reusedChildReason: reusedChildProof.proven ? null : reusedChildProof.reason,
          allowedExit: allowed.exitCode,
          refusedDirectExit: refusedDirect.exitCode,
          refusedDirectDenied: isDenied(refusedDirect.message),
          refusedChildExit: refusedChild.exitCode,
          refusedChildDenied: isDenied(refusedChild.message),
          writes,
        };
        const expected = {
          initialProven: true,
          reusedDirectProven: false,
          reusedDirectReason: 'start-mismatch',
          reusedChildProven: false,
          reusedChildReason: 'start-mismatch',
          allowedExit: 0,
          refusedDirectExit: 1,
          refusedDirectDenied: true,
          refusedChildExit: 1,
          refusedChildDenied: true,
          writes: ['sim-valid'],
        };

        ctx.recorder.event('els.linux-pane-token-proof-2', actual);
        ctx.recorder.event(SIMKIT_METRIC_EVENT, {
          tasks: 4,
          completed: 4,
          hints: 0,
          calls: 6,
          timeMs: 85,
        });

        return isDeepStrictEqual(actual, expected)
          ? { ok: true }
          : { ok: false, reason: 'reused-pid-proof-mismatch', diff: `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}` };
      } finally {
        try {
          await close?.();
        } finally {
          if (prevOwner === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV];
          else process.env[AUTH_OWNER_TOKEN_ENV] = prevOwner;
          if (prevPane === undefined) delete process.env[AUTH_PANE_TOKEN_ENV];
          else process.env[AUTH_PANE_TOKEN_ENV] = prevPane;
          socketDir.close();
        }
      }
    },
  },
];
