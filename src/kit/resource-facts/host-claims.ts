// HOST-CLAIM-DOOR (대표 12-06 13:2x «this is what the GUARDIAN should have decided. Is the GUARDIAN doing its job?») — the one door a
// process asks before it starts work on its own host.
//
// S: 12-06 a fleet batch on msb1 decomposed big goals and started 16 nested `decompose-sub-*` batches at once (4 lanes × parents ·
//    no per-host cap). Each nested batch read the host load when it started; all saw the same low number; msb1 reached 124/32 and
//    gates · landing checks · the guardian pulse itself died on timeouts.
// C: the guardian owns the hosts' room (load/ncpu under its scale_headroom) but nothing a starter called asked it — every placer
//    read its own snapshot of the load, and siblings started in the same second never saw each other.
// Q: one door, policy in YAML, that counts the claims already made on the host (live processes only) and the claims the load
//    reading cannot show yet, against the guardian's room?
// A: decideHostClaim (pure) ⊕ claimHostSlot (live · file claims under {stateRoot}/res/host-claims/<host>/<kind>/ · one mkdir lock).
//    Policy: graphs/policies/host-claims.yaml (per kind max_per_host · cpu_per_claim · load lag · stale facts) ⊕ the guardian's
//    scale_headroom (graphs/loop-agents/guardian/agent.yaml · its phase knob).
// 세 얼굴: 관측 = the claim files (pid ⊕ at ⊕ kind) ⊕ the decision's `why` line · 판단 근거 = host-claims.yaml ⊕ the guardian's room ·
//          수복과 인계 = a claim whose process is gone is dropped at the next ask (never a stuck slot) · a refused claim waits and asks
//          again (the caller's bounded wait), it never starts anyway.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, hostname, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface HostClaimKind { readonly maxPerHost: number; readonly cpuPerClaim: number }
export interface HostClaimPolicy {
  readonly staleFactMaxMin: number; readonly unmeasuredMax: number; readonly loadLagSec: number;
  readonly kinds: Readonly<Record<string, HostClaimKind>>;
}
export const hostClaimsPolicyPath = (repo = resolve(import.meta.dir, '../../..')): string => join(repo, 'graphs', 'policies', 'host-claims.yaml');

/** Strict parse — a bad key names itself. */
export function parseHostClaimsPolicy(text: string): HostClaimPolicy {
  const doc = parseYaml(text) as Record<string, unknown> | null;
  if (!doc || typeof doc !== 'object') throw new Error('host-claims policy: not a mapping');
  const n = (v: unknown, k: string, min = 0): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`host-claims policy: ${k} must be a number ≥ ${min}`);
    return v;
  };
  const kindsIn = doc.kinds;
  if (!kindsIn || typeof kindsIn !== 'object') throw new Error('host-claims policy: kinds must be a mapping');
  const kinds: Record<string, HostClaimKind> = {};
  for (const [k, v] of Object.entries(kindsIn as Record<string, Record<string, unknown>>)) {
    kinds[k] = { maxPerHost: n(v?.max_per_host, `kinds.${k}.max_per_host`, 1), cpuPerClaim: n(v?.cpu_per_claim, `kinds.${k}.cpu_per_claim`) };
  }
  return { staleFactMaxMin: n(doc.stale_fact_max_min, 'stale_fact_max_min'), unmeasuredMax: n(doc.unmeasured_max, 'unmeasured_max', 1),
    loadLagSec: n(doc.load_lag_sec, 'load_lag_sec'), kinds };
}
export const loadHostClaimsPolicy = (path = hostClaimsPolicyPath()): HostClaimPolicy => parseHostClaimsPolicy(readFileSync(path, 'utf8'));

/** One live claim on the host (any kind). */
export interface HostClaim { readonly kind: string; readonly atMs: number; /** the claim file (its own id) */ readonly id?: string }
/** The host's load reading: the local live loadavg, or the guardian's fact for the host. */
export interface HostReading { readonly load1: number | null; readonly ncpu: number | null; readonly atMs: number | null }
export interface HostClaimDecision { readonly grant: boolean; readonly why: string; readonly held: number; readonly room: number | null }

/**
 * Pure. Grant a new `kind` claim on a host when (1) the kind's live claims stay under max_per_host and (2) the guardian's room —
 * ⌊ncpu × headroom − load1⌋ — still covers cpu_per_claim for the new claim plus every claim (any kind) the reading has not seen
 * yet (made after reading − load_lag_sec). An unmeasured / stale reading gives at most unmeasured_max claims of the kind.
 */
export function decideHostClaim(input: { kind: string; claims: readonly HostClaim[]; reading: HostReading; headroom: number; nowMs: number; policy: HostClaimPolicy }): HostClaimDecision {
  const k = input.policy.kinds[input.kind];
  const held = input.claims.filter(c => c.kind === input.kind).length;
  if (!k) return { grant: false, why: `kind ${input.kind} is not in host-claims.yaml`, held, room: null };
  if (held >= k.maxPerHost) return { grant: false, why: `${held}/${k.maxPerHost} ${input.kind} claims already on this host`, held, room: null };
  const r = input.reading;
  const fresh = typeof r.load1 === 'number' && typeof r.ncpu === 'number' && r.ncpu > 0 && r.atMs !== null && (input.nowMs - r.atMs) <= input.policy.staleFactMaxMin * 60_000;
  if (!fresh) {
    return held < input.policy.unmeasuredMax ? { grant: true, why: `load unmeasured — ${held + 1}/${input.policy.unmeasuredMax} claim(s) allowed`, held, room: null }
      : { grant: false, why: `load unmeasured — ${held}/${input.policy.unmeasuredMax} claim(s) already`, held, room: null };
  }
  const room = Math.floor(r.ncpu! * input.headroom - r.load1!);
  const seenBefore = r.atMs! - input.policy.loadLagSec * 1000;
  const unseen = input.claims.filter(c => c.atMs > seenBefore).reduce((n, c) => n + (input.policy.kinds[c.kind]?.cpuPerClaim ?? k.cpuPerClaim), 0);
  const left = room - unseen;
  return left >= k.cpuPerClaim
    ? { grant: true, why: `room ${room} − unseen ${unseen} = ${left} ≥ ${k.cpuPerClaim} (load ${r.load1}/${r.ncpu} · headroom ${input.headroom})`, held, room }
    : { grant: false, why: `no guardian room: ${room} − unseen ${unseen} = ${left} < ${k.cpuPerClaim} (load ${r.load1}/${r.ncpu} · headroom ${input.headroom})`, held, room };
}

// ── live ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const claimsDir = (stateRoot: string, host: string): string => join(stateRoot, 'res', 'host-claims', host);
const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** The live claims on this host (a claim whose process is gone is removed on read). */
export function readHostClaims(stateRoot: string, host: string): HostClaim[] {
  const dir = claimsDir(stateRoot, host);
  if (!existsSync(dir)) return [];
  const out: HostClaim[] = [];
  for (const kind of readdirSync(dir)) {
    if (kind.startsWith('.') || !statSync(join(dir, kind)).isDirectory()) continue;
    const files = readdirSync(join(dir, kind)); // an unreadable kind dir throws → the claim is refused (fail-closed · never «0 claims»)
    for (const f of files) {
      if (f.startsWith('.')) continue; // a claim being written (published by rename when complete)
      const p = join(dir, kind, f);
      let c: { pid?: number; at?: number } | null = null;
      try { c = JSON.parse(readFileSync(p, 'utf8')) as { pid?: number; at?: number }; } catch { c = null; }
      if (c && typeof c.pid === 'number' && typeof c.at === 'number') {
        if (pidAlive(c.pid)) out.push({ kind, atMs: c.at, id: p }); else rmSync(p, { force: true }); // its process is gone
        continue;
      }
      // unreadable: the owner pid is also the file name's first field (`<pid>-<at>-<rand>.json`) — removed only when that process
      // is gone; otherwise counted (a read error never frees a slot) at its mtime
      const owner = Number(f.split('-')[0]);
      if (Number.isSafeInteger(owner) && owner > 0 && !pidAlive(owner)) { rmSync(p, { force: true }); continue; }
      let mtimeMs: number = Date.now(); try { mtimeMs = statSync(p).mtimeMs; } catch { /* vanished between list and stat · counted once */ }
      out.push({ kind, atMs: mtimeMs, id: p });
    }
  }
  return out;
}

export interface HostClaimDeps {
  readonly stateRoot?: string; readonly host?: string; readonly nowMs?: number; readonly pid?: number;
  readonly policy?: HostClaimPolicy; readonly headroom?: () => number; readonly reading?: (host: string) => HostReading;
}
const shortHost = (): string => { try { return (require('../../hq/hq.js') as typeof import('../../hq/hq.js')).hqLocalHostName() || hostname().split('.')[0]!.toLowerCase(); } catch { return hostname().split('.')[0]!.toLowerCase(); } };
const liveHeadroom = (): number => (require('../../guardian-agent/def.js') as typeof import('../../guardian-agent/def.js')).gp('scale_headroom');
/** This host: the live loadavg (the guardian's probe reads the same for its own host) — fresher than any pulse row. */
const localReading = (): HostReading => ({ load1: loadavg()[0] ?? null, ncpu: cpus().length, atMs: Date.now() });

/**
 * Ask the guardian for one `kind` slot on this host. Granted → a claim file (pid ⊕ at) and its release; refused → the why (the
 * caller waits and asks again). Never throws — an unreadable policy / lock refuses (fail-closed: no claim, no start).
 */
export function claimHostSlot(kind: string, deps: HostClaimDeps = {}): { granted: true; why: string; release: () => void } | { granted: false; why: string } {
  try {
    const stateRoot = deps.stateRoot ?? (require('../../instance/resolve.js') as typeof import('../../instance/resolve.js')).effectiveInstanceRoot();
    const host = deps.host ?? shortHost();
    const nowMs = deps.nowMs ?? Date.now();
    const policy = deps.policy ?? loadHostClaimsPolicy();
    // No lock (nothing to break, nothing to leave behind): write the claim first, then decide counting EVERY other live claim.
    // Two claimers racing each see the other's file (whichever reads last saw both) → at worst both step back and ask again;
    // never both over the line. A refused claim removes its own file.
    const dir = join(claimsDir(stateRoot, host), kind); mkdirSync(dir, { recursive: true });
    const name = `${deps.pid ?? process.pid}-${nowMs}-${Math.random().toString(36).slice(2, 8)}.json`;
    const file = join(dir, name); const tmp = join(dir, `.${name}`);
    writeFileSync(tmp, JSON.stringify({ pid: deps.pid ?? process.pid, at: nowMs, kind }));
    renameSync(tmp, file); // published whole — a reader never sees half a claim
    try {
      const headroom = (deps.headroom ?? liveHeadroom)();
      const reading = (deps.reading ?? localReading)(host);
      const others = readHostClaims(stateRoot, host).filter(c => c.id !== file);
      const d = decideHostClaim({ kind, claims: others, reading, headroom, nowMs, policy });
      if (!d.grant) { rmSync(file, { force: true }); return { granted: false, why: d.why }; }
      return { granted: true, why: d.why, release: () => { rmSync(file, { force: true }); } };
    } catch (e) { rmSync(file, { force: true }); throw e; } // no grant → no claim left behind
  } catch (e) { return { granted: false, why: `host claim door unreadable: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200) }; }
}
