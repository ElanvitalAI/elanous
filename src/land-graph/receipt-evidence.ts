import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FACTS_TTL_MS, resourceFacts } from '../kit/resource-facts/index.js';
import type { Focused, Receipt } from './land-graph.js';
import { HOST_UNAVAILABLE, hostUnavailable } from './receipt-rehome.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import type { FetchReceiptSource } from './review-hold.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { fileSshDownMemory, sshDownRememberMin, type SshDownMemory } from './ssh-down-memory.js';
import { AsyncLocalStorage } from 'node:async_hooks';

const receiptRound = new AsyncLocalStorage<Set<string>>();
/** Scope connection failures to a collection walk, not to a later signing read. */
export function withReceiptRound<T>(run: () => T): T { return receiptRound.run(new Set(), run); }

/** Local copies of focused.raw a receipt dir may carry (seat mirrors: <dir>/focused.raw · raws/ · raw/ · the verified mirror), then the
 *  host temp rawDir. Every copy is SHA-checked against the receipt — any one that verifies is the same bytes. */
function localFocusedResult(r: Receipt): { raw: string | null; invalid: boolean } {
  const cands = [join(r.dir, 'focused.raw'), join(r.dir, VERIFIED_MIRROR), join(r.dir, 'raws', 'focused.raw'), join(r.dir, 'raw', 'focused.raw'), ...(r.rawDir ? [join(r.rawDir, 'focused.raw')] : [])];
  let invalid = false;
  for (const p of cands) {
    try {
      if (!statSync(p).isFile()) continue;
      const buf = readFileSync(p);
      if (!r.focusedSha || !/^[a-f0-9]{64}$/.test(r.focusedSha) || createHash('sha256').update(buf).digest('hex') !== r.focusedSha) { invalid = true; continue; }
      return { raw: buf.toString('utf8'), invalid };
    } catch { /* missing → next */ }
  }
  return { raw: null, invalid };
}

/** The files of these receipt folders as one comparable value: receipt, summary, focused raw and its mirrors, marks — any file rewritten in place
 *  changes it. */
export function receiptEvidence(dirs: readonly string[]): unknown[] {
  const under = (p: string): string[] => { try { return [p, ...readdirSync(p, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? under(join(p, e.name)) : [join(p, e.name)]))]; } catch { return [p]; } };
  return [...dirs].sort().flatMap(under).sort().map(f => { const s = statSync(f, { throwIfNoEntry: false }); return s ? [f, s.mtimeMs, s.ctimeMs, s.size] : [f]; });
}

export function localFocusedRaw(r: Receipt): string | null {
  return localFocusedResult(r).raw;
}

/** The guardian ledger's verdict on a receipt host now (active plus retired rows · cached FACTS_TTL_MS). */
export function liveHostUnavailable(host: string): string | null {
  const facts = resourceFacts();
  return hostUnavailable(host, [...facts.hosts, ...(facts.retiredHosts ?? [])]);
}

/** Result of reading focused-test evidence from the pregate receipt host. */
export type RemoteGrep = ((host: string, rawDir: string) => {
  ok: boolean;
  stdout: string;
  missing: boolean;
  skipped?: string;
}) & { unavailable?: (host: string) => string | null };

export type SshRun = (host: string, cmd: string) => {
  status: number | null;
  stdout: string;
};

const sshRun: SshRun = (host, cmd) => {
  const out = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', host, cmd],
    { encoding: 'utf8', timeout: 30_000 }); // Source: coach-land.sh reads the raw the same way (30 s bound).
  return { status: out.status, stdout: out.stdout ?? '' };
};
/**
 * JUDGE-BUTLER-PHANTOM-CAPSULE (12-02 22:02→23:4x): thousands of receipts name msb1/minim5/mbp; with those hosts offline every
 * read paid a 10 s ssh connect timeout in series, so the judge tick hit its 600 s graph bound, never saved, and its expired
 * leases held 8/8 capsule slots. A host whose ssh could not connect (exit 255 · spawn timeout = null) is remembered as down for
 * the rest of this process: later raws on it read 'unreadable' at once (fail-closed — the same answer the slow path gave).
 * Each tick is a new process, so a host that comes back is asked again on the next tick.
 * LAND-RECEIPT-REHOME (대표 12-03): a host the guardian ledger rules out (unhealthy · reserved · declared off) is never ssh'd at all —
 * skipped at once with reason `host-unavailable` (fail-closed 'unreadable'; the tick re-gates the head on an available host).
 */
export function createSshGrep(run: SshRun = sshRun): RemoteGrep { return createLedgerSshGrep(run, liveHostUnavailable, liveSshDownMemory()); }
/** LAND-DECIDE-SLOW-PR: the cross-tick down memory of this state root (null = the policy key is absent → per-process memory only). */
export function liveSshDownMemory(): SshDownMemory | null {
  try { const min = sshDownRememberMin(); return min ? fileSshDownMemory(elanousStateRoot(), min * 60_000) : null; } catch { return null; }
}
/** createSshGrep with the ledger verdict (and the cross-tick down memory) injected (tests · sims). */
export function createLedgerSshGrep(run: SshRun, unavailable: (host: string) => string | null, memory: SshDownMemory | null = null): RemoteGrep {
  const down = new Set<string>();
  const remembered = (host: string): string | null => { try { return memory?.downUntil(host) ?? null; } catch { return null; } };
  const grep: RemoteGrep = (host, rawDir) => {
    const off = (() => { try { return unavailable(host); } catch { return null; } })();
    if (off) return { ok: false, stdout: '', missing: false, skipped: off };
    if (down.has(host.toLowerCase()) || receiptRound.getStore()?.has(host.toLowerCase())) return { ok: false, stdout: '', missing: false };
    // LAND-DECIDE-SLOW-PR: a host an earlier tick could not connect to answers at once until the window passes
    const until = remembered(host);
    // r1: not copied into the per-process set (no expiry there) — past `until` this same reader asks again
    if (until) return { ok: false, stdout: '', missing: false, skipped: `${HOST_UNAVAILABLE} ${host} (ssh connection failed · remembered until ${until})` };
    const path = `'${`${rawDir}/focused.raw`.replace(/'/g, `'\\''`)}'`;
    const out = run(host, `f=${path}; [ -f "$f" ] || { echo RAW-MISSING; exit 3; }; cat -- "$f"`);
    if (out.status === 255 || out.status === null) {
      receiptRound.getStore()?.add(host.toLowerCase());
      try { memory?.markDown(host); } catch { /* per-process memory holds it */ }
      // r1: a failure the shared memory now holds expires with it (this reader asks again past `until`) — the per-process set
      // (no expiry) only stands in when there is no memory or its write failed
      if (!remembered(host)) down.add(host.toLowerCase());
    }
    return { ok: out.status === 0, stdout: out.stdout, missing: out.status === 3 && /RAW-MISSING/.test(out.stdout) };
  };
  grep.unavailable = (host: string) => {
    const until = remembered(host);
    if (until) return `${HOST_UNAVAILABLE} ${host} (ssh connection failed · remembered until ${until})`;
    return down.has(host.toLowerCase()) ? `${HOST_UNAVAILABLE} ${host} (ssh connection failed)` : unavailable(host);
  };
  return grep;
}
const sshGrep: RemoteGrep = createSshGrep();

/** Unavailability from a guardian ledger snapshot or an SSH probe failure recorded by the process's remote grep. */
export function liveReceiptHostUnavailable(
  host: string,
  hosts?: ReadonlyArray<Pick<HostFact, 'host' | 'health' | 'note'> & { readonly state?: string }>,
): string | null {
  // Active hosts are the default route. Retired/removed rows remain an explicit
  // answer for receipt reads; an unlisted seat host still falls through to SSH.
  const facts = hosts ? undefined : resourceFacts();
  const registry = hosts ?? [...facts!.hosts, ...(facts!.retiredHosts ?? [])];
  return hostUnavailable(host, registry) ?? sshGrep.unavailable?.(host) ?? null;
}

/**
 * Focused pass/fail of a receipt: local raw (SHA-checked) → ssh to the receipt host → the receipt's own focused step exit.
 * pregate.py keeps raws only in a host temp dir (mkdtemp res-a161-*) that the host sweeps within hours; the GREEN lane
 * mirrors receipt.json + SUMMARY.json only. When the raw is gone the step exit is all that is left (`swept`).
 */
export function readFocused(r: Receipt, remote: RemoteGrep = sshGrep): Focused {
  const local = localFocusedResult(r);
  if (local.raw !== null) return parseFocused(local.raw);
  if (!r.rawDir) return 'unreadable';
  // LAND-DECIDE-REMOTE-RAW-MIRROR: a raw already known swept is not asked again (the host temp dir never comes back).
  const sweptMark = join(r.dir, SWEPT_MARK);
  const swept = (): Focused => typeof r.focusedExit === 'number' ? { swept: true, exit: r.focusedExit } : 'unreadable';
  // LAND-DECIDE-HOT-PATH: a host that said RAW-MISSING is not asked again (its temp dir never comes back) — with a local copy that
  // does not verify the answer is 'unreadable', exactly what the host's RAW-MISSING gave it below.
  if (sweptMarked(sweptMark, r)) return local.invalid ? 'unreadable' : swept();
  const out = remote(r.host, r.rawDir);
  if (out.ok) {
    if (!r.focusedSha || !/^[a-f0-9]{64}$/.test(r.focusedSha) || createHash('sha256').update(out.stdout, 'utf8').digest('hex') !== r.focusedSha) return 'unreadable';
    // LAND-DECIDE-REMOTE-RAW-MIRROR (12-07 08:3x 실측: the land tick re-read the same remote raws over ssh every tick — ~13 % of
    // a 2,562 s tick in ssh to receipt hosts): the SHA-verified raw is mirrored where localFocusedResult looks first (and re-verifies).
    mirrorVerifiedRaw(r.dir, out.stdout);
    return parseFocused(out.stdout);
  }
  if (!out.missing) return 'unreadable';
  try { writeFileSync(sweptMark, `${r.host}\t${r.rawDir}\n`, { flag: 'wx' }); } catch { /* next read asks again */ }
  return local.invalid ? 'unreadable' : swept();
}
/**
 * LAND-DECIDE-HOT-PATH (12-15 08:1x · read-only replay of the HQ land state: `focused` 26 calls = 11.3 s of one decide pass, every one an
 * ssh to msb1 / minim5 — 22 of 423 cached receipts re-asked on EVERY tick): a receipt dir re-gated under the same name keeps the earlier
 * run's focused.raw, which never verifies against the new receipt — so the mirror write (`wx`) failed on it and a host RAW-MISSING was
 * never remembered (`|| local.invalid`): ssh per read, forever. The verified raw now goes to its own name beside the stale copy (the stale
 * file is left as it was) and the host's RAW-MISSING is remembered whatever the local copy says.
 */
const VERIFIED_MIRROR = 'focused.raw.verified';
function mirrorVerifiedRaw(dir: string, raw: string): void {
  try { writeFileSync(join(dir, 'focused.raw'), raw, { flag: 'wx' }); return; } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return; // read-only: next read asks again
  }
  const tmp = join(dir, `${VERIFIED_MIRROR}.${process.pid}.tmp`);
  try { writeFileSync(tmp, raw); renameSync(tmp, join(dir, VERIFIED_MIRROR)); } catch { /* raced / read-only: next read asks again */ }
}
/** The «host said RAW-MISSING» mark next to a receipt (host ⊕ rawDir — a different raw location is asked again). */
const SWEPT_MARK = 'focused.raw.swept';
function sweptMarked(file: string, r: Receipt): boolean {
  try { return readFileSync(file, 'utf8').trim() === `${r.host}\t${r.rawDir}`; } catch { return false; }
}

export function parseFocused(text: string): Focused {
  // bun summary lines: « 26 pass» / « 0 fail» (one leading space). Last match wins — a raw may hold a baseline run first.
  const last = (re: RegExp) => { let m: RegExpExecArray | null = null; for (const x of text.matchAll(re)) m = x; return m; };
  const pass = last(/^\s*(\d+) pass\s*$/gm); const fail = last(/^\s*(\d+) fail\s*$/gm);
  return pass && fail ? { pass: Number(pass[1]), fail: Number(fail[1]) } : 'unreadable';
}

export function createReceiptSourceFetcher(run: SshRun, unavailable: typeof liveHostUnavailable, now: () => number, memory: SshDownMemory | null = null): FetchReceiptSource {
  const retryAfter = new Map<string, number>();
  return (host, path) => {
    // Keep the host out of option position and quote the remote file as data.
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(host) || !path.startsWith('/') ||
        (retryAfter.get(host) ?? -Infinity) > now() || unavailable(host)) return null;
    // LAND-DECIDE-SLOW-PR: a host an earlier tick could not connect to is not asked again inside the window
    if ((() => { try { return memory?.downUntil(host) ?? null; } catch { return null; } })()) return null;
    retryAfter.delete(host);
    const quoted = "'" + path.replace(/'/g, "'\\''") + "'";
    const out = run(host, `cat -- ${quoted}`);
    if (out.status === 255 || out.status === null) { retryAfter.set(host, now() + FACTS_TTL_MS); try { memory?.markDown(host); } catch { /* the in-process retryAfter holds it */ } }
    return out.status === 0 ? out.stdout : null;
  };
}

export const fetchReceiptSource = createReceiptSourceFetcher(sshRun, liveHostUnavailable, Date.now, liveSshDownMemory());
