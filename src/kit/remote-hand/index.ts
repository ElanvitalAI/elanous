// REMOTE-HAND-TABS (대표 11-29 16:3x «mshq 부하가 커질 수 있으니 원격 탭으로도 띄워 달라 · HND 공간에 원격 탭을 같이») — a hand
// that runs on another els host (node-b · minim5) while its mail, board and work ledger stay on HQ.
//
// S: hands are one pool on HQ (the HND space · seat-open door); every new hand was a local tab, so the HQ load grew with the pool.
// C: a remote eln TUI reads its own host's stores — `eln msg list` / `eln work next` there see an empty inbox and another board,
//    and the wake (eln-mail-watch) never reaches it. The 11-25 TC-H-REMOTE-1 tab worked through a hand-made `.hq-bin` wrapper.
// A: the hand door makes that wrapper itself for every remote hand (seats/<SEAT>/.hq-bin/eln · msg|work|release|checklist →
//    `ssh <hq> eln …` under the seat's name), opens the tab with `els new --host` on PATH=.hq-bin, and binds the registry row
//    to that host (host · els target · wake els) — msg-wake types into a remote eln tab (its mail lives on HQ).
//
// 세 얼굴: 관측 = registry row host ⊕ `els ls` remote panes ⊕ the first-turn readback (work-next row of the seat on HQ) ·
//          판단 근거 = burst-actuators.yaml lanes.hands placement · 수복과 인계 = a hand without a first turn is closed and
//          quarantined by the same pool rule (closer = `els pane close <host:address>`).
import { spawnSync } from 'node:child_process';

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/** The wrapper a remote hand's tab puts first on PATH. Pure. The seat is fixed when the hand is made (Terra #40851 ①: the
 *  folder name of $PWD changed with every `cd` — a call from a worktree went to HQ under the worktree's name). */
export function remoteHandWrapper(hqSsh: string, seat: string, hqSeatsRoot: string): string {
  if (!HOST.test(hqSsh)) throw new Error(`remote hand: invalid hq ssh name ${hqSsh}`);
  if (!SEAT.test(seat)) throw new Error(`remote hand: invalid seat ${seat}`);
  if (/[\s'"$`\\]/.test(hqSeatsRoot)) throw new Error(`remote hand: unsafe seats root ${hqSeatsRoot}`);
  return [
    '#!/bin/zsh',
    '# REMOTE-HAND-TABS — written by the hand door (src/kit/remote-hand). Federation stores live on HQ: msg|work|release|checklist',
    '# go there under this seat\'s name; everything else (turns · git · tests) runs on this host.',
    `SEAT=${seat}`,
    'REAL=$HOME/.local/share/elanous/bin/eln',
    'case "$1" in',
    '  msg|work|release|checklist)',
    '    q=(${(q)@})',
    `    exec ssh -o BatchMode=yes -o ConnectTimeout=8 ${hqSsh} "cd ${hqSeatsRoot}/$SEAT && ELANOUS_TRACK=$SEAT ELANOUS_REMOTE_HOST=$(hostname -s) ~/.local/share/elanous/bin/eln \${q[*]}" ;;`,
    '  *) exec $REAL "$@" ;;',
    'esac',
    '',
  ].join('\n');
}

/** The tab command: PATH=<seat folder>/.hq-bin first, then the installed eln · the seat fixed (not read from $PWD). Pure. */
export function remoteHandCommand(seat: string, dir: string): string[] {
  if (!SEAT.test(seat)) throw new Error(`remote hand: invalid seat ${seat}`);
  if (/[\s'"$`\\]/.test(dir)) throw new Error(`remote hand: unsafe seat path ${dir}`);
  // ELANOUS_HQ_ELN = the same wrapper for the TUI's in-process idle knock (REMOTE-HAND-KNOCK-HQ · tui/seat-work-pull): without
  // it the knock walked this host's empty board and the hand never took a first turn on HQ.
  return ['/bin/zsh', '-lc', `export PATH=${dir}/.hq-bin:$HOME/.local/share/elanous/bin:$PATH ELANOUS_TRACK=${seat} ELANOUS_HQ_ELN=${dir}/.hq-bin/eln; exec eln`];
}

/** Registry target of a remote pane: `els:<ws/tab/pane>` without the host prefix (the remote els server's own address). Pure. */
export function remoteTargetOf(address: string, host: string): string {
  const local = address.startsWith(`${host}:`) ? address.slice(host.length + 1) : address;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(local)) throw new Error(`remote hand: unexpected pane address ${address}`);
  return `els:${local}`;
}

export interface RemoteHandDeps {
  /** Run argv, stdin optional → {status, stdout, stderr}. */
  run(argv: readonly string[], stdin?: string, timeoutMs?: number): { status: number | null; stdout: string; stderr: string };
}

const liveRun: RemoteHandDeps['run'] = (argv, stdin, timeoutMs = 30_000) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, ...(stdin !== undefined ? { input: stdin } : {}) });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
};

/**
 * Open one remote hand: seat folder ⊕ wrapper on the host (ssh) → `els new --host` in the home workspace → {address}. The
 * seat folder path is the same on both hosts and on HQ (one user, one layout: <seatsRoot>/<SEAT>). Throws with the failing step.
 */
export function openRemoteHand(input: { seat: string; host: string; ws: string; seatsRoot: string; hqSsh: string; elsBin: string; timeoutSec: number }, deps: RemoteHandDeps = { run: liveRun }): { address: string; pane: string } {
  if (!SEAT.test(input.seat)) throw new Error(`remote hand: invalid seat ${input.seat}`);
  if (!HOST.test(input.host)) throw new Error(`remote hand: invalid host ${input.host}`);
  const dir = `${input.seatsRoot}/${input.seat}`;
  if (/[\s'"$`\\]/.test(dir)) throw new Error(`remote hand: unsafe seat path ${dir}`);
  const hqRoot = input.seatsRoot.replace(/\/seats\/?$/, '');
  const workDir = `${hqRoot}/work/${input.seat}`;
  const scratchDir = `${hqRoot}/tmp/${input.seat}`;
  const prep = deps.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', input.host,
    `mkdir -p '${dir}/.hq-bin' '${workDir}' '${scratchDir}' && cat > '${dir}/.hq-bin/eln' && chmod +x '${dir}/.hq-bin/eln' && cp '${dir}/.hq-bin/eln' '${dir}/.hq-bin/elanous'`],
  remoteHandWrapper(input.hqSsh, input.seat, input.seatsRoot), input.timeoutSec * 1000);
  if (prep.status !== 0) throw new Error(`remote hand ${input.seat}@${input.host}: seat folder (ssh exit ${prep.status}: ${prep.stderr.trim().slice(0, 100)})`);
  const made = deps.run([input.elsBin, 'new', '--host', input.host, '--ws', input.ws, '--cwd', dir, '--title', input.seat, '--', ...remoteHandCommand(input.seat, dir)], undefined, input.timeoutSec * 1000);
  if (made.status !== 0) throw new Error(`remote hand ${input.seat}@${input.host}: els new exit ${made.status}: ${(made.stderr || made.stdout).trim().slice(0, 100)}`);
  let out: { address?: unknown; pane?: unknown };
  try { out = JSON.parse(made.stdout.trim().split('\n').pop() ?? '') as typeof out; } catch { throw new Error(`remote hand ${input.seat}@${input.host}: els new answer unreadable`); }
  if (typeof out.address !== 'string' || typeof out.pane !== 'string') throw new Error(`remote hand ${input.seat}@${input.host}: els new gave no pane`);
  return { address: out.address, pane: out.pane };
}
