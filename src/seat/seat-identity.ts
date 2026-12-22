// SEAT-IDENTITY-WITHOUT-SEAT-STATE (대표 11-30 05:4x «seat-state 폴더 없이도 동작하게 구조를 바꿔라») — the ONE door that
// names the seat a process (or a pane's working folder) belongs to.
//
// S: 11-30 05:2x HAND-03·04·11·13·16 opened in ~/elanous-hq/seats/<SEAT> before anyone made ~/elanous-hq/seat-state/<SEAT>.
//    Every TUI-side reader gated identity on that folder: the manifest row got no seat (seat control could not reach the tab),
//    the boot mail snapshot returned null (mail watch never bound · 31–53 mails unread · 12 h without a turn), `els update-all`
//    / `update-seat` treated the seatless TUI as «not a seat» and the tab kept its old build. #40904 made the folder at boot —
//    a patch on the symptom; the folder stayed an INPUT.
// A: identity comes from the registry-side facts below, in this order. The seat-state folder is an OUTPUT (writers create
//    their own file when they need it); nothing here reads it.
//      1. cwd `…/seats/<SEAT>` (innermost segment)  — the seat folder the pane runs in (els `paneSeat`, msg `seatFromCwd` agree)
//      2. env ELANOUS_TRACK                         — the els seat-pane stamp (`els seat open` → seatIdentity → ELANOUS_TRACK)
//      3. env ELANOUS_SEAT                          — an explicit seat for the process
//      4. seat-registry.json target = this els pane  — `els:<ws>/<tab>/<ELANOUS_ELS_PANE>` → the row's address
//      5. env COORD_ID                              — the legacy herdr seat name
//    A worker child pane (ELANOUS_ELS_PARENT_PANE) is never a seat, nor is a passive duplicate TUI (ELANOUS_SEAT_PASSIVE). Env sources (2–5) count only at nest depth 0: a child an
//    eln process spawned (ELANOUS_NEST_DEPTH ≥ 1) inherits its parent's env, and two TUIs on one seat would split its mail.
//    Judging ANOTHER process by its working folder (seat control · update-all) passes `env: {}` — only the folder speaks.
// 관측: callers log `source` (which fact named the seat) · 판단 근거: the order above · 수복과 인계: an unnamed eln tab is reported
//    by update-all as «unidentified tab», never skipped silently.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type SeatIdentitySource = 'cwd:seats' | 'env:ELANOUS_TRACK' | 'env:ELANOUS_SEAT' | 'registry:els-pane' | 'env:COORD_ID';
/** The priority order, first match wins (pinned by test). */
export const SEAT_IDENTITY_ORDER: readonly SeatIdentitySource[] = ['cwd:seats', 'env:ELANOUS_TRACK', 'env:ELANOUS_SEAT', 'registry:els-pane', 'env:COORD_ID'];

export interface SeatIdentity { readonly seat: string; readonly source: SeatIdentitySource }
export type SeatIdentityEnv = Readonly<Record<string, string | undefined>>;
export interface SeatIdentityInput {
  readonly cwd: string;
  /** Process env (default process.env). Pass `{}` to judge another process by its folder only. */
  readonly env?: SeatIdentityEnv;
  /** HQ home for the registry (default the user home). */
  readonly home?: string;
  /** Registry rows (address · target) — default: `<seat-state root>/seat-registry.json`, read only when sources 1–3 miss. */
  readonly registry?: () => readonly { readonly address: string; readonly target?: string }[];
}

const SEAT_ID = /^[A-Z][A-Z0-9_-]{0,63}$/;
const SEAT_IN_PATH = /(?:^|\/)seats\/([A-Za-z][A-Za-z0-9_-]{0,63})(?=\/|$)/g;
const clean = (v: string | undefined): string => (v ?? '').trim();
const asSeat = (raw: string): string | null => { const up = raw.trim().toUpperCase(); return SEAT_ID.test(up) ? up : null; };

/** The HQ seat-state root — the one path rule (a seat's folder under it is created by whoever writes there, never required). */
export function seatStateRoot(home: string = homedir()): string { return join(home, 'elanous-hq', 'seat-state'); }

/** The seat named by a working folder alone (innermost `seats/<SEAT>`), or null. */
export function seatOfFolder(cwd: string): string | null {
  const m = [...cwd.matchAll(SEAT_IN_PATH)].at(-1)?.[1];
  return m ? asSeat(m) : null;
}

function registryRows(home: string): readonly { readonly address: string; readonly target?: string }[] {
  try {
    const mod = require('../loops/seat-registry.js') as typeof import('../loops/seat-registry.js');
    const read = mod.readSeatRegistry(mod.seatRegistryPath(seatStateRoot(home)));
    return read.status === 'ready' && read.registry ? read.registry.seats : [];
  } catch { return []; }
}

/** The seat registered for one els pane id (`els:<ws>/<tab>/<pane>` target), or null. */
export function seatOfElsPane(pane: string, rows: readonly { readonly address: string; readonly target?: string }[]): string | null {
  const id = clean(pane);
  if (!id) return null;
  const hit = rows.filter(r => typeof r.target === 'string' && r.target.startsWith('els:') && r.target.split('/').at(-1) === id);
  return hit.length === 1 ? asSeat(hit[0]!.address) : null; // two rows on one pane = not an identity
}

/** A fake CLI may name only its explicitly provisioned simulation seat, never a real identity source.
 * Only SIM- names are accepted. The canonical sibling layout pins mail/state and HOME to the same world and rejects symlink escapes.
 * A missing or inconsistent fixture stays seatless; the real identity order below is unchanged. */
function simulationSeat(input: SeatIdentityInput, env: SeatIdentityEnv): SeatIdentity | null {
  const seat = asSeat(clean(env.ELANOUS_TEST_SEAT));
  const base = clean(env.ELANOUS_TEST_SEAT_ROOT);
  const depth = clean(env.ELANOUS_NEST_DEPTH);
  if (!seat || !seat.startsWith('SIM-') || !base || env.ELANOUS_STATE_DIR_SOURCE !== 'test' || (depth && depth !== '0')
    || clean(env.ELANOUS_ELS_PARENT_PANE) || clean(env.ELANOUS_SEAT_PASSIVE)) return null;
  try {
    const world = realpathSync(base);
    const cwd = join(world, 'seats', seat);
    const home = join(world, 'home');
    if (realpathSync(input.cwd) !== cwd || realpathSync(clean(env.ELANOUS_STATE_DIR)) !== cwd
      || realpathSync(clean(env.ELANOUS_CONFIG_DIR)) !== cwd || realpathSync(clean(env.HOME)) !== home
      || realpathSync(input.home ?? clean(env.HOME)) !== home) return null;
    return { seat, source: 'cwd:seats' };
  } catch { return null; } // Incomplete fixture paths cannot grant a seat.
}

/** Resolve the seat (first match of {@link SEAT_IDENTITY_ORDER}) — null = this is not a seat. Never reads seat-state/<SEAT>. */
export function resolveSeatIdentity(input: SeatIdentityInput): SeatIdentity | null {
  const env = input.env ?? process.env;
  if (env.ELANOUS_LLM_MODE === 'fake') return simulationSeat(input, env); // No fallback to real authority.
  if (clean(env.ELANOUS_ELS_PARENT_PANE)) return null; // a worker child shares its parent's folder but is not that seat
  // SEAT-TUI-SINGLETON-PASSIVE — a TUI that found its seat already driven (seat-drive-lease.ts) marks its own env: it and
  // its children are «not a seat» (no seat mail, loops, steward). Judging another process passes `env: {}` — unaffected.
  if (clean(env.ELANOUS_SEAT_PASSIVE)) return null;
  const folder = seatOfFolder(input.cwd);
  if (folder) return { seat: folder, source: 'cwd:seats' };
  const depth = clean(env.ELANOUS_NEST_DEPTH);
  if (depth && depth !== '0') return null; // inherited env names the parent, not this child
  const track = asSeat(clean(env.ELANOUS_TRACK));
  if (track) return { seat: track, source: 'env:ELANOUS_TRACK' };
  const explicit = asSeat(clean(env.ELANOUS_SEAT));
  if (explicit) return { seat: explicit, source: 'env:ELANOUS_SEAT' };
  const pane = clean(env.ELANOUS_ELS_PANE);
  if (pane) {
    const seat = seatOfElsPane(pane, (input.registry ?? (() => registryRows(input.home ?? homedir())))());
    if (seat) return { seat, source: 'registry:els-pane' };
  }
  const coord = asSeat(clean(env.COORD_ID));
  return coord ? { seat: coord, source: 'env:COORD_ID' } : null;
}
