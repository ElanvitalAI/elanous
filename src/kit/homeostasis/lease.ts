// kit/homeostasis/lease — the single-writer lease per (agent · duty) (대표 08:34 «대리와 회복 중인 GUARDIAN 이 같은 순간에 행동하지
// 않게»). The lease is a compare-and-swap log of immutable version files `<key>.v<n>.json`: every mutation (take · renew · release)
// reads the newest version n, decides, and publishes version n+1 with link(2) — which fails when n+1 already exists. So acquire,
// renew and release are serialized per key: of every writer that read the same version exactly one lands, the others re-read.
// The fencing token is `gen` — the version that GRANTED the current holder, stable for the whole grant (renews keep it): renew and
// release must present it, so a stale owner (even one with the same holder name, e.g. an older GUARDIAN run whose lease expired and
// was taken over) can neither extend nor delete a newer lease (review #42826 must-fix 2). acquire never re-enters a live grant —
// not even for the same holder name; so one EXECUTION is a fresh acquire (outer.ts takes `<key>.run` per playbook run while the
// deputy's standing grant is renewed under its token — two passes of one deputy never execute together).
// The first format (`<key>.json` · O_EXCL ⊕ claim files · #42826) never reached an installed build (installed 0.4.6-dev.0 was built
// from 8f0ae7ae before #42826 landed) and left no live lease dir — so there is no mixed-version window to bridge; it is not read.
//
// 세 얼굴: 관측 = <state>/homeostasis/leases/<key>.v<n>.json ({holder|null · until · gen}) — the newest file is the lease /
//          판단 근거 = holder ⊕ gen ⊕ until vs now / 수복과 인계 = a lost acquire returns the holder (the caller records `yielded`) ·
//          renew/release only with the holder's own token.
import { closeSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export interface LeaseRow { readonly holder: string; readonly until: string; readonly gen: number }
export type LeaseResult = { readonly ok: true; readonly gen: number; readonly renewed: boolean } | { readonly ok: false; readonly holder: string; readonly until: string };

interface VersionRow { readonly holder: string | null; readonly until: string; readonly gen: number }
/** `row` null with n > 0 = the newest version is unreadable (corrupt · bad `until`) — `mtimeMs` dates it. */
interface Current { readonly n: number; readonly row: VersionRow | null; readonly mtimeMs: number }

const KEY_RE = /^[a-z0-9][a-z0-9.-]{0,120}$/u;
const versionRe = (key: string): RegExp => new RegExp(`^${key.replace(/\./gu, '\\.')}\\.v(\\d+)\\.json$`, 'u');
const versions = (dir: string, key: string): number[] => {
  const re = versionRe(key);
  let names: string[] = [];
  try { names = readdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  return names.map(f => re.exec(f)?.[1]).filter((x): x is string => !!x).map(Number);
};
const vpath = (dir: string, key: string, n: number): string => join(dir, `${key}.v${n}.json`);
const parseRow = (text: string): VersionRow | null => {
  try {
    const j = JSON.parse(text) as Partial<VersionRow>;
    return (j.holder === null || typeof j.holder === 'string') && typeof j.until === 'string' && Number.isFinite(Date.parse(j.until)) && typeof j.gen === 'number' ? j as VersionRow : null;
  } catch { return null; }
};

/** The newest version (n = 0 · row null when the key was never leased). A version file is published whole (link of a written tmp). */
function current(dir: string, key: string): Current {
  for (;;) {
    const vs = versions(dir, key);
    if (!vs.length) return { n: 0, row: null, mtimeMs: 0 };
    const n = Math.max(...vs);
    try {
      const fd = openSync(vpath(dir, key, n), 'r');
      try { return { n, row: parseRow(readFileSync(fd, 'utf8')), mtimeMs: fstatSync(fd).mtimeMs }; } finally { closeSync(fd); }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } // compacted between readdir and read — read again
  }
}

/** Publish version n+1 iff nobody published it first and it is still the newest. Compacts versions older than n afterwards. */
function cas(dir: string, key: string, n: number, row: VersionRow): boolean {
  const tmp = join(dir, `.${key}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const fd = openSync(tmp, 'wx', 0o600);
  try { writeSync(fd, JSON.stringify(row)); } finally { closeSync(fd); }
  const target = vpath(dir, key, n + 1);
  try { linkSync(tmp, target); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e; }
  finally { try { unlinkSync(tmp); } catch { /* gone */ } }
  // a writer that read a version already compacted away could link a hole below the newest — readers never see it (they take the
  // newest), and the writer must not believe it won
  if (Math.max(...versions(dir, key)) !== n + 1) { try { unlinkSync(target); } catch { /* gone */ } return false; }
  for (const v of versions(dir, key)) if (v < n) { try { unlinkSync(vpath(dir, key, v)); } catch { /* another compactor */ } }
  return true;
}

const live = (row: VersionRow | null, now: Date): row is VersionRow & { holder: string } => !!row && row.holder !== null && Date.parse(row.until) > now.getTime();
/** Fail-closed: an unreadable newest version is treated as a live grant of an unknown holder until one ttl past its write — a corrupt
 *  file never hands the duty to a second writer while the first may still run. The ttl is the key's own: every grant of a key
 *  (`<agent>.<duty>` · `.run`) is made and renewed with that agent's ladder.lease_min (outer.ts · live.ts runDutyPlaybook), and a
 *  version file is written at grant/renew time — so mtime + ttl ≥ the lost `until`. */
const UNREADABLE = '(unreadable lease)';
const corruptUntil = (cur: Current, ttlMin: number): number | null => (cur.n > 0 && cur.row === null ? cur.mtimeMs + ttlMin * 60_000 : null);

export function leaseDir(stateRoot: string): string { return join(stateRoot, 'homeostasis', 'leases'); }

/** Acquire the lease `key` for `holder` until now + ttl. A live lease refuses — whoever holds it, the same holder name included (a
 *  holder keeps its grant through renewLease with its token). Exactly one holder at a time — racers on one version: one wins, the
 *  rest re-read and see it. Throws only on an fs error. */
export function acquireLease(dir: string, key: string, holder: string, ttlMin: number, now: Date): LeaseResult {
  if (!KEY_RE.test(key)) throw new Error(`lease key ${key} is not a slug`);
  mkdirSync(dir, { recursive: true });
  const until = new Date(now.getTime() + ttlMin * 60_000).toISOString();
  for (;;) {
    const cur = current(dir, key);
    if (live(cur.row, now)) return { ok: false, holder: cur.row.holder, until: cur.row.until };
    const cu = corruptUntil(cur, ttlMin);
    if (cu !== null && cu > now.getTime()) return { ok: false, holder: UNREADABLE, until: new Date(cu).toISOString() };
    // free (never leased · released · expired · unreadable for longer than one ttl): the new grant's token is its own version
    if (cas(dir, key, cur.n, { holder, until, gen: cur.n + 1 })) return { ok: true, gen: cur.n + 1, renewed: false };
  }
}

/** Extend the lease only while `holder` still holds it under its grant token `gen` (kept · a lease past `until` that nobody took is
 *  still ours). */
export function renewLease(dir: string, key: string, holder: string, gen: number, ttlMin: number, now: Date): LeaseResult {
  const until = new Date(now.getTime() + ttlMin * 60_000).toISOString();
  for (;;) {
    const cur = current(dir, key);
    if (!cur.row || cur.row.holder !== holder || cur.row.gen !== gen) return { ok: false, holder: cur.row?.holder ?? '-', until: cur.row?.until ?? '' };
    if (cas(dir, key, cur.n, { holder, until, gen })) return { ok: true, gen, renewed: true };
  }
}

/** Release the lease only when `holder` holds it under its grant token `gen` (a stale run of the same holder name cannot free a newer
 *  grant · there is no token-less release — a caller without its token lets the grant expire). */
export function releaseLease(dir: string, key: string, holder: string, gen: number): boolean {
  for (;;) {
    const cur = current(dir, key);
    if (!cur.row || cur.row.holder !== holder || cur.row.gen !== gen) return false;
    if (cas(dir, key, cur.n, { holder: null, until: new Date().toISOString(), gen: cur.row.gen })) return true;
  }
}

export function leaseHolder(dir: string, key: string, now: Date): LeaseRow | null {
  const cur = current(dir, key);
  return live(cur.row, now) ? { holder: cur.row.holder, until: cur.row.until, gen: cur.row.gen } : null;
}
