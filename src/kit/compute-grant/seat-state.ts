import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { publishStateChange } from '../../nexus/config/user-config.js';
import { basename, dirname, join } from 'node:path';

export interface SeatEntry { relay: string; grant: string; seat: string; token: string; from: string; jobs: string[]; until: string; redeemedAt: string;
  /** class code v1 — where the class key went (never the key itself) */
  llm?: { provider: string; envKey: string; profile: string; providerId: string; model: string; limit?: string; expiresAt?: string };
  /** what the code gave, as the server named it (provider-credential · credits · …) — older seats: inferred from `llm` */
  benefit?: CodeBenefit;
  /** GRANT-REDEEM-IDEMPOTENT-DEVICE — the code ⊕ this device's retry key for it, kept after success: the same code typed again on
   *  this device asks with the same key, so the relay hands back the same seat (store.redeem retry · no new seat taken). */
  code?: string; redeemKey?: string; bundle?: boolean }
/** A code's benefit as the server names it: the device chooses a handler by `kind`; `name` ⊕ `until` make the result line. */
export interface CodeBenefit { kind: string; name: string; until: string }
export const seatsFile = (instanceRoot: string) => join(instanceRoot, 'compute-grant', 'seats.json');
/** `offer` — what the preview showed: after a lost answer and a restart, a full code can still show it and be asked again. */
interface PendingRedeem { code: string; relay: string; key: string; at: string; offer?: { from: string; jobs: string[]; perSeat: string; left: string; until: string } }
export interface SeatState { seats: SeatEntry[]; pending: PendingRedeem[] }

/** The seat file. A missing file = empty · `strict` (before a write) refuses an unreadable or corrupt file instead of treating it
 *  as empty, so a redeem never overwrites seat tokens it failed to read. */
function readState(path: string, strict: boolean): SeatState {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { seats: [], pending: [] };
    if (strict) throw new Error(`seat file unreadable: ${(e as NodeJS.ErrnoException)?.code ?? 'error'}`);
    return { seats: [], pending: [] };
  }
  try {
    const v = JSON.parse(text) as Partial<SeatState>;
    // Keep usable entries in file order. Only a normal update persists the filtered state.
    if (Array.isArray(v.seats)) return {
      seats: v.seats.filter(s => s !== null && typeof s === 'object' && typeof s.grant === 'string' && Array.isArray(s.jobs)),
      pending: Array.isArray(v.pending) ? v.pending.filter(p => p !== null && typeof p === 'object'
        && typeof p.code === 'string' && typeof p.relay === 'string' && typeof p.key === 'string') : [],
    };
  } catch { /* fall through */ }
  if (strict) throw new Error('seat file is not valid — left untouched');
  return { seats: [], pending: [] };
}
export const readSeats = (path: string): SeatEntry[] => readState(path, false).seats;
export const readPending = (path: string): PendingRedeem[] => readState(path, false).pending;

function writeState(path: string, state: SeatState): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  const root = dirname(dirname(path));
  const publish = () => renameSync(tmp, path);
  try {
    if (path === seatsFile(root)) publishStateChange(root, path, publish);
    else if (basename(path) === basename(deviceSeatsFile(root))) publishStateChange(dirname(path), path, publish);
    else publish();
  } finally { rmSync(tmp, { force: true }); }
}

/** Read-modify-write under an exclusive lock file (two redeems at once never drop each other's seat). */
export async function updateState(path: string, change: (s: SeatState) => SeatState): Promise<void> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.lock`;
  for (let i = 0; ; i++) {
    try { closeSync(openSync(lock, 'wx', 0o600)); break; } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) { rmSync(lock, { force: true }); continue; } } catch { /* gone */ } // 출처: 내부 문서 `COMPUTE-GRANT` §3b — a crashed writer's lock
      if (i >= 200) throw new Error('seat file is busy'); // 출처: 내부 문서 `COMPUTE-GRANT` §3b — ~5 s of 25 ms waits
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  try { writeState(path, change(readState(path, true))); } finally { rmSync(lock, { force: true }); }
}

// CLASS-SEAT-ONE-PER-DEVICE — one install id and one seat file per device for the apps that redeem codes (the Elanous desktop ·
// the standalone Atelier app), so a student who uses both on one PC holds one seat per credit part, not two (12-15: the desktop used
// sha256(its userData) and its own seat file, Atelier its own id and file → a class sized students + 5 could run out). Paths under
// ~/.elanous with the names Atelier's policy declares (atelier-product.yaml code_entry.install_file · shared_seats_file).
// 🔗 내부 문서 `COMPUTE-GRANT` §9k
export const deviceSeatsFile = (home: string) => join(home, '.elanous', 'grant-seats.json');
export const deviceInstallIdFile = (home: string) => join(home, '.elanous', 'device-install-id');
/** what the relay accepts as an install id (relay.ts redeem · `bad-install` otherwise) */
const INSTALL_ID = /^[A-Za-z0-9-]{8,64}$/;

function hasLegacySeats(home: string, userDataDir: string): boolean {
  const legacy = seatsFile(userDataDir);
  return readSeats(legacy).length > 0 || readSeats(`${legacy}.moved-to-device`).length > 0 || readSeats(deviceSeatsFile(home)).length > 0;
}

/** The device's install id: the file's · else created once (exclusive create) taking over `adopt` — this app's own earlier id, so a
 *  code it already redeemed keeps its seat on a retry — when that is a valid id (and when `userDataDir` is given, only if prior
 *  seats exist so two PCs with the same account/path do not share sha256(userDataDir)), else a random one. Two apps racing: the file wins. */
export function deviceInstallId(home: string, adopt?: string | null, opts?: { userDataDir?: string }): string {
  const file = deviceInstallIdFile(home);
  const read = () => { try { const v = readFileSync(file, 'utf8').trim(); return INSTALL_ID.test(v) ? v : null; } catch { return null; } };
  const existing = read();
  if (existing) return existing;
  const canAdopt = adopt && INSTALL_ID.test(adopt) && (!opts?.userDataDir || hasLegacySeats(home, opts.userDataDir));
  const id = canAdopt ? adopt : randomBytes(16).toString('hex');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try { writeFileSync(file, `${id}\n`, { flag: 'wx', mode: 0o600 }); } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
    // the file is there but empty or broken (review r1 ①): replace it whole (tmp + rename) so the id persists — otherwise every
    // call would answer a new random id and every redeem a new seat. Another app racing: whichever rename lands last is read back.
    if (!read()) {
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, `${id}\n`, { mode: 0o600 });
      renameSync(tmp, file);
    }
  }
  return read() ?? id;
}

/** Move an app's own seat file into the device file, once: every seat (by grant ⊕ seat) and pending redeem (by code ⊕ relay) merged
 *  — the device file's entry wins a tie — under the seat-file lock, then the old file renamed `<file>.moved-to-device` (kept: nothing
 *  is deleted, so no seat is lost). No old file, or the same file → nothing. */
export async function adoptSeatsInto(from: string, to: string): Promise<{ moved: number }> {
  if (from === to) return { moved: 0 };
  try { statSync(from); } catch { return { moved: 0 }; }
  const old = readState(from, true); // unreadable or corrupt → throws, nothing moved (never treated as empty)
  let moved = 0;
  await updateState(to, (s) => {
    const seatKey = (x: SeatEntry) => `${x.grant}\u0000${x.seat}`;
    const pendingKey = (x: PendingRedeem) => `${x.code}\u0000${x.relay}`;
    const haveSeats = new Set(s.seats.map(seatKey));
    const havePending = new Set(s.pending.map(pendingKey));
    const seats = old.seats.filter((x) => !haveSeats.has(seatKey(x)));
    moved = seats.length;
    return { seats: [...s.seats, ...seats], pending: [...s.pending, ...old.pending.filter((x) => !havePending.has(pendingKey(x)))] };
  });
  renameSync(from, `${from}.moved-to-device`);
  return { moved };
}
