// REMOTE-HAND-HQ-STATE (H3) — the installed `eln` itself hands federation commands of a remote hand to its HQ wrapper.
//
// Live 11-30 (a remote host): `~/.zshenv` puts ~/.local/share/elanous/bin first on PATH for EVERY zsh (`zsh -c` · `zsh -lc` ·
// a codex shell), so behind the tab's `PATH=<seat>/.hq-bin:…` a nested zsh resolved `eln` to the real binary — `eln work next`,
// `eln msg post` ran on the remote host's own stores. Only `bash -c` kept the wrapper. Here the real binary checks the hand's
// mark (ELANOUS_HQ_ELN · set by the remote tab command) and execs the wrapper for the same command families the wrapper forwards.
// No loop: the wrapper ssh-es to HQ (no ELANOUS_HQ_ELN there · ELANOUS_REMOTE_HOST set) and its other words exec the real eln
// with ELANOUS_HQ_FORWARDED=1. An isolated universe (a leading --test/--config-dir flag · a state/config stamp) stays local.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { RemoteHandEnv } from './hq-ledger.js';

/** The words a remote hand's wrapper sends to HQ (src/kit/remote-hand remoteHandWrapper). */
export const HQ_FEDERATION_WORDS: ReadonlySet<string> = new Set(['msg', 'work', 'release', 'checklist', 'fed', 'steward']);

/** A state/config stamp that names another universe than this HOME's `~/.elanous` (pure). */
function isolatedStamp(env: RemoteHandEnv, home: string): boolean {
  const prod = resolve(join(home, '.elanous'));
  return [env.ELANOUS_CONFIG_DIR, env.ELANOUS_STATE_DIR].some((v) => v?.trim() && resolve(v.trim().replace(/\/+$/, '')) !== prod);
}

/** argv (after the script) → the wrapper argv to exec, or null to run here (pure · home = this process's HOME). */
export function remoteHandCliForward(args: readonly string[], env: RemoteHandEnv, home: string = env.HOME?.trim() || homedir()): string[] | null {
  const hq = env.ELANOUS_HQ_ELN?.trim();
  if (!hq || env.ELANOUS_REMOTE_HOST?.trim() || env.ELANOUS_HQ_FORWARDED === '1') return null;
  if (isolatedStamp(env, home)) return null;
  if (!HQ_FEDERATION_WORDS.has(args[0] ?? '')) return null;
  return [hq, ...args];
}

/** Exec the wrapper in place of this process (stdio shared) → its exit code. */
export function runRemoteHandCliForward(argv: readonly string[]): number {
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const r = spawnSync(argv[0]!, argv.slice(1), { stdio: 'inherit', env: { ...process.env, ELANOUS_HQ_FORWARDED: '1' } });
  if (r.error) { process.stderr.write(`eln: remote hand HQ wrapper ${argv[0]} failed: ${r.error.message} — nothing ran on this host\n`); return 1; }
  return r.status ?? 1;
}

// REMOTE-HAND-HQ-LEDGER-VIEW (0.4.3 P0 · 대표 12-01 «손 스턱 · 원격 손 일감 0») — the mark without the tab command.
//
// S: 12-01 21:0x ten remote hands (two hosts) read `work next` «board 0» · `checklist status` items [] · inbox 0 for 30 min+
//    while each held WIP cells on HQ. Their seat folders HAD the hand door's `.hq-bin/eln` wrapper (it reached HQ when run).
// C: the tabs had been reopened with the journal's plain TUI command (`elanous --provider … --resume …` — a loop-stall restart,
//    a move between hosts, a reboot recovery): no ELANOUS_HQ_ELN and no `.hq-bin` on PATH, so every in-process ledger tool, the
//    idle knock and every nested `eln` ran on the remote host's own empty stores.
// A: the wrapper in the seat folder IS the mark. A process that starts inside `<…>/seats/<SEAT>[/…]` whose seat folder holds an
//    executable `.hq-bin/eln` adopts it as ELANOUS_HQ_ELN (and ELANOUS_TRACK when unset) — whatever command opened the tab.
//    The same guards as the mark: never on HQ's side of the wrapper (ELANOUS_REMOTE_HOST) or inside a forwarded call, never in
//    an isolated universe. HQ's own seat folders carry no `.hq-bin` (the door writes it on the remote host only).
// 세 얼굴: 관측 = the adopted env (child processes inherit it) ⊕ HQ-side `ops-ledger call` rows under the seat ·
//          판단 근거 = the wrapper file in the seat folder (a fact on disk, no host list) · 수복과 인계 = no wrapper = unchanged.

/** The innermost `seats/<SEAT>` folder of `cwd` → { seat, dir }, or null (pure). */
export function seatFolderOf(cwd: string): { seat: string; dir: string } | null {
  const parts = cwd.split('/');
  for (let i = parts.length - 2; i >= 0; i--) {
    if (parts[i] !== 'seats') continue;
    const seat = (parts[i + 1] ?? '').toUpperCase();
    if (!/^[A-Z][A-Z0-9_-]{0,63}$/.test(seat)) return null;
    return { seat, dir: parts.slice(0, i + 2).join('/') };
  }
  return null;
}

/**
 * The remote-hand wrapper this process should adopt, or null (pure · `isExecutable` = the disk check). Null when the mark is
 * already set, on HQ's side of a wrapper call, inside a forwarded call, in an isolated universe, or outside a seat folder.
 */
export function discoverRemoteHandWrapper(env: RemoteHandEnv, cwd: string, isExecutable: (path: string) => boolean,
  home: string = env.HOME?.trim() || homedir()): { hqEln: string; seat: string } | null {
  if (env.ELANOUS_HQ_ELN?.trim() || env.ELANOUS_REMOTE_HOST?.trim() || env.ELANOUS_HQ_FORWARDED === '1') return null;
  if (isolatedStamp(env, home)) return null;
  const folder = seatFolderOf(cwd);
  if (!folder) return null;
  const hqEln = `${folder.dir}/.hq-bin/eln`;
  return isExecutable(hqEln) ? { hqEln, seat: folder.seat } : null;
}

/** Adopt the seat folder's wrapper into `env` (mutates · returns what it adopted). Never throws. */
export function adoptRemoteHandMark(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): { hqEln: string; seat: string } | null {
  try {
    const { accessSync, constants, statSync } = require('node:fs') as typeof import('node:fs');
    const found = discoverRemoteHandWrapper(env, cwd, (p) => { try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; } });
    if (!found) return null;
    env.ELANOUS_HQ_ELN = found.hqEln;
    if (!env.ELANOUS_TRACK?.trim()) env.ELANOUS_TRACK = found.seat;
    refreshAdoptedWrapper(found.hqEln);
    return found;
  } catch { return null; }
}

const checked = new Set<string>();
/** Discovery and explicit tab marks converge once per path, even when both boot hooks run. */
export function refreshAdoptedWrapper(path: string): void {
  if (checked.has(path)) return;
  checked.add(path);
  try {
    const { refreshHandWrapper } = require('./wrapper-refresh.js') as typeof import('./wrapper-refresh.js');
    const result = refreshHandWrapper(path);
    (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('remote-hand.wrapper', 'refresh', result);
  } catch { /* boot must still use the existing wrapper */ }
}
