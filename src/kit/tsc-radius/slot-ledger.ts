import { SLOT_KINDS, type SlotKind, type TscRadiusPolicy } from './index.js';

export interface SlotEntry {
  id: string;
  pid: number;
  kind: string;
  gb: number;
  startedAt: number;
  owner: string;
  processIdentity?: string;
  retainOnOwnerDeath?: true;
  session?: string;
  /** Host identity is repeated in each row so a copied execution ledger remains attributable. */
  server?: string;
  /** The lane that owns this heavy reservation; the opposite lane can see it while queued. */
  lane?: 'gate-desk' | 'manual-tool' | 'web-build';
  oppositeLane?: 'gate-desk' | 'manual-tool' | 'web-build';
  oppositeLaneVisible?: true;
  /** A body's own process group. The seat stays while either it or the batch lives; `left` = the batch stopped watching, so only the group counts. */
  group?: number;
  groupIdentity?: string;
  left?: true;
}
export interface HostMemory { totalGb: number; availableGb: number }
/** A fleet body's seat: `body:<kind>`. Its owner is the batch that runs it, and the seat goes when the batch and the body's processes are gone. */
export const BODY_SEAT = 'body:';
/** A hand tab's seat: `hand:<runtime>`. It lives as long as the tab's own process, and never counts as a body at work. */
export const HAND_SEAT = 'hand:';
/** The seat of a landing or pregate check, held by the shell around it. A type check inside it takes its own slot. */
export const CHECK_SEAT = 'check:';
const held = (kind: string) => [BODY_SEAT, HAND_SEAT, CHECK_SEAT].some(p => kind.startsWith(p));
export type SlotVerdict = { ok: true; why: string; capGb: number; usedGb: number } | { ok: false; why: string; capGb: number; usedGb: number; never?: true };

/** Legacy ports use lease expiry; identity-aware ports retain uncertain holders and reclaim only a proven reused PID. */
export function liveEntries(entries: readonly SlotEntry[], now: number, alive: (pid: number) => boolean, policy: TscRadiusPolicy['slots'], identity?: (pid: number) => string | undefined, survivors?: (entry: SlotEntry) => boolean | undefined): SlotEntry[] {
  return entries.filter((e) => {
    // This build cannot infer the lease or identity rules of a future kind.
    if (!SLOT_KINDS.includes(e.kind as SlotKind)) {
      if (!held(e.kind)) return alive(e.pid);
      const lives = (pid: number, target: number, was?: string) => { if (!alive(target)) return false; const is = was ? identity?.(pid) : undefined; return !is || is === was; };
      return (!e.left && lives(e.pid, e.pid, e.processIdentity)) || (!!e.group && lives(e.group, -e.group, e.groupIdentity));
    }
    const kind = e.kind as SlotKind;
    // A dead or reused launcher PID says nothing about surviving compiler descendants — inside the lease.
    // TSC-SLOT-LEAK-RECLAIM (12-09 22:5x KST · TRAIN-MERGE-STALL-1209): «protected forever» leaked every killed / rebooted
    // launcher's slot (macOS has no /proc identity): minim5 held 41 of 48 GB for pids dead since before its boot · msb1 167 GB ·
    // every train tsc shard waited the full wait_sec → no-free-slot → re-host (≈18 min per train · 2 merges/h). A compiler
    // descendant is bounded by its runner's timeout (≤ lease), so past the lease a protected entry is the plain rule below.
    if (e.retainOnOwnerDeath && now - e.startedAt < policy.leaseSec[kind] * 1000) {
      const current = e.processIdentity ? identity?.(e.pid) : undefined;
      const gone = !alive(e.pid) || !!(current && e.processIdentity && current !== e.processIdentity);
      return !gone || survivors?.(e) !== false;
    }
    if (!alive(e.pid)) return false;
    if (now - e.startedAt < policy.leaseSec[kind] * 1000) return true;
    if (!identity) return e.retainOnOwnerDeath === true;
    const current = identity(e.pid);
    return !e.processIdentity || !current || current === e.processIdentity;
  });
}

/**
 * Pure. The reserve this host keeps for the OS and its seats: `mem_reserve_gb`, capped at `mem_reserve_frac` of MemTotal so a small host
 * (a 30 GB spot worker) is not reserved out of every typecheck (TSC-SLOT-FAILFAST · 내부 문서 `SMART-RECEIPT` §4.9 ①).
 * 64 GB and larger hosts keep the full `mem_reserve_gb` (frac 0.25 × 64 = 16).
 */
export function effectiveReserveGb(mem: HostMemory, policy: TscRadiusPolicy['slots']): number {
  const frac = Number.isFinite(policy.memReserveFrac) && policy.memReserveFrac > 0 ? policy.memReserveFrac : 1;
  return Math.min(policy.memReserveGb, mem.totalGb * frac);
}

/**
 * Pure. May one more `kind` start? Ledger GB + this kind ≤ MemTotal − reserve, and MemAvailable − reserve ≥ this kind
 * (the second test also covers typecheck started by a launcher that does not use the ledger yet).
 * `never: true` = this kind can not fit this host even with an empty ledger and all memory free — waiting cannot help.
 */
export function admitSlot(kind: string, live: readonly SlotEntry[], mem: HostMemory, policy: TscRadiusPolicy['slots'], need = policy.gb[kind as SlotKind], keepGb = 0): SlotVerdict {
  const reserve = effectiveReserveGb(mem, policy) + keepGb;
  const capGb = mem.totalGb - reserve;
  const usedGb = live.reduce((sum, e) => sum + e.gb, 0);
  const shown = Math.round(reserve * 10) / 10;
  if (need > capGb) return { ok: false, never: true, why: `never-fits: ${kind} ${need} GB > ${Math.floor(capGb)} GB (MemTotal ${Math.floor(mem.totalGb)} − reserve ${shown})`, capGb, usedGb };
  if (usedGb + need > capGb) return { ok: false, why: `ledger full: ${live.length} running ≈ ${usedGb} GB + ${kind} ${need} GB > ${Math.floor(capGb)} GB`, capGb, usedGb };
  if (mem.availableGb - reserve < need) return { ok: false, why: `mem available ${Math.floor(mem.availableGb)} GB − ${shown} reserve < ${kind} ${need} GB`, capGb, usedGb };
  return { ok: true, why: `${kind} ${need} GB · ${usedGb + need}/${Math.floor(capGb)} GB`, capGb, usedGb };
}

/** Pure. The seat of one type check inside a body, given what HQ says of one check and one child harness. A small host gives the check what one
 *  body leaves, so the body that asks never waits for itself. */
export function bodyCheckGb(sizes: Readonly<Record<string, number>>, mem: HostMemory, policy: TscRadiusPolicy['slots']): number {
  const room = mem.totalGb - effectiveReserveGb(mem, policy);
  return Math.max(1, Math.min(sizes[CHECK_SIZE] ?? policy.gb.affected, room - (sizes['child-harness'] ?? 0)));
}
/** The name of a check among the sizes HQ sends. */
export const CHECK_SIZE = 'check';

/** Pure. The seat of a check whose real size is known. Beside another type check it asks for that size. As the only one it takes what is
 *  free of it and never less than the policy number, so a host that ran one check before still runs one. */
export function besideGb(sizeGb: number, leastGb: number, live: readonly SlotEntry[], mem: HostMemory, policy: TscRadiusPolicy['slots']): number {
  const reserve = effectiveReserveGb(mem, policy), cap = mem.totalGb - reserve;
  const room = live.some(e => SLOT_KINDS.includes(e.kind as SlotKind)) ? cap : Math.min(cap - live.reduce((sum, e) => sum + e.gb, 0), mem.availableGb - reserve);
  return Math.max(leastGb, Math.min(sizeGb, Math.floor(room)));
}
/** Pure. What a kind of check really takes: the size nine of its last twenty runs stayed under. */
export const seenSizeGb = (sizes: readonly number[]): number => [...sizes].sort((a, b) => a - b)[Math.ceil(sizes.length * 0.9) - 1] ?? 0;   // not-policy: the 90th percentile DIRECTOR named (12-23)

export type HeavyWorkLane = 'gate-desk' | 'manual-tool' | 'web-build';

export interface HeavyWorkReceipt {
  server: string;
  timestamp: number;
  jobType: 'full-type-check' | 'web-build';
  lockOwner: HeavyWorkLane;
  oppositeLane: HeavyWorkLane;
  oppositeLaneVisible: boolean;
  state: 'acquired' | 'queued' | 'refused' | 'released';
  reason?: string;
}

export interface SlotPorts {
  now(): number;
  alive(pid: number): boolean;
  identity?(pid: number): string | undefined;
  session?(pid: number): string | undefined;
  survivors?(entry: SlotEntry): boolean | undefined;
  /** Real compiler launchers can outlive their parent; retain their reservation after parent death. */
  retainOnOwnerDeath?: true;
  memory(): HostMemory;
  /** Physical host cores, when known. */
  cores?(): number;
  /** Exclusive ledger lock: true = held. Live ports move a dead holder's lock aside; a live holder's is never broken. */
  lock(): boolean;
  unlock(): void;
  /** Who holds the lock now. `id` changes with every new holder. */
  lockHolder?(): { id: string; shown: string } | null;
  /** Durable execution ledger for heavy work; a missing writer is fail-closed for callers that require evidence. */
  heavyReceipt?(receipt: HeavyWorkReceipt): void;
  read(): SlotEntry[];
  write(entries: SlotEntry[]): void;
  sleep(ms: number): void;
  log(line: string): void;
}

/** Two acquisitions by one process in the same millisecond must not share an id (release would drop both). */
let slotSeq = 0;

export type AcquireResult = { ok: true; entry: SlotEntry; waitedMs: number } | { ok: false; why: string; waitedMs: number };

/** Wait in the host queue until `kind` fits, then record it — or give up after `wait_sec` («no-free-slot»). A kind that can never fit
 * this host (`never-fits`) is refused at once: 12-07 a 30 GB spot waited 600 s for a 14 GB .d.ts emit on every pregate. */
export function acquireSlot(kind: SlotKind | `${typeof BODY_SEAT | typeof HAND_SEAT | typeof CHECK_SEAT}${string}`, holder: { pid: number; owner: string; gb?: number; /** what the kind asks when no other type check runs here; `gb` is then its measured size */ leastGb?: number; /** left free on top of the reserve */ keepGb?: number;
  /** Heavy-work provenance. Full checks from either lane share the same host lock. */ lane?: HeavyWorkLane; server?: string; oppositeLane?: HeavyWorkLane;
  /** taken even when full, if no live seat has this prefix */ firstOf?: string }, ports: SlotPorts, policy: TscRadiusPolicy['slots'], waitSec = policy.waitSec): AcquireResult {
  const full = (value: string) => value === 'gate-full' || value === 'land-full';
  const webBuild = holder.lane === 'web-build';
  const heavy = (full(kind) || webBuild) && !!holder.lane && !!holder.server;
  const receipt = (state: HeavyWorkReceipt['state'], reason?: string): void => {
    if (!heavy || !ports.heavyReceipt) return;
    ports.heavyReceipt({ server: holder.server!, timestamp: ports.now(), jobType: webBuild ? 'web-build' : 'full-type-check', lockOwner: holder.lane!, oppositeLane: holder.oppositeLane ?? (holder.lane === 'gate-desk' ? 'manual-tool' : 'gate-desk'), oppositeLaneVisible: true, state, ...(reason ? { reason } : {}) });
  };
  const known = SLOT_KINDS.includes(kind as SlotKind);
  if (!known && !(held(kind) && holder.gb)) throw new Error(`unknown slot kind: ${kind}`);
  const asked = holder.gb ?? (holder.lane === 'web-build' ? policy.gb['pwa-env'] : policy.gb[kind as SlotKind]);
  const started = ports.now();
  let lastWhy = 'ledger lock busy';
  let announced = false;
  let blocked: { id: string; since: number } | null = null;
  for (;;) {
    if (ports.lock()) {
      blocked = null;
      try {
        const now = ports.now();
        const live = liveEntries(ports.read(), now, (pid) => ports.alive(pid), policy, ports.identity, ports.survivors);
        const mem = ports.memory(), need = holder.leastGb ? besideGb(asked, holder.leastGb, live, mem, policy) : asked;
        const fullBusy = ports.cores?.() === 8 && full(kind) && live.some(entry => full(entry.kind));
        const webBuildBusy = ports.cores?.() === 8 && ((webBuild && live.some(entry => full(entry.kind))) || (full(kind) && live.some(entry => entry.lane === 'web-build')));
        const heavyBusy = fullBusy || webBuildBusy;
        const capacity = admitSlot(kind, live, mem, policy, need, holder.keepGb);
        const verdict: SlotVerdict = heavyBusy
          ? { ok: false, why: webBuildBusy ? 'web build holds heavy-work lock on 8-core host' : 'full type check already running on 8-core host', capGb: capacity.capGb, usedGb: capacity.usedGb }
          : capacity;
        if (!heavyBusy && (verdict.ok || (holder.firstOf && !live.some(e => e.kind.startsWith(holder.firstOf!))))) {
          const entry: SlotEntry = { id: `${holder.pid}-${now}-${++slotSeq}`, pid: holder.pid, kind, gb: need, startedAt: now, owner: holder.owner, ...(holder.server ? { server: holder.server } : {}), ...(holder.lane ? { lane: holder.lane } : {}), ...(holder.oppositeLane ? { oppositeLane: holder.oppositeLane, oppositeLaneVisible: true } : {}), processIdentity: ports.identity?.(holder.pid), retainOnOwnerDeath: known ? ports.retainOnOwnerDeath : undefined, session: ports.session?.(holder.pid) };
          ports.write([...live, entry]);
          receipt('acquired');
          ports.log(`TSC_SLOT acquired kind=${kind} owner=${holder.owner} ${verdict.why} waited=${Math.round((now - started) / 1000)}s`);
          return { ok: true, entry, waitedMs: now - started };
        }
        if (live.length !== ports.read().length) ports.write(live);
        lastWhy = verdict.why;
        if (!verdict.ok && heavy) receipt('queued', verdict.why);
        if (!verdict.ok && verdict.never) {
          if (heavy) receipt('refused', verdict.why);
          const waited = now - started;
          ports.log(`TSC_SLOT refused kind=${kind} owner=${holder.owner} reason=never-fits why="${verdict.why}" waited=${Math.round(waited / 1000)}s`);
          return { ok: false, why: verdict.why, waitedMs: waited };
        }
      } finally { ports.unlock(); }
    } else {
      // The lock is held for a moment at a time. One holder keeping it past lock_stale_sec is stuck, and queueing behind it is silent.
      const lockedBy = ports.lockHolder?.() ?? null;
      if (!lockedBy || lockedBy.id !== blocked?.id) blocked = lockedBy && { id: lockedBy.id, since: ports.now() };
      else if (ports.now() - blocked.since >= policy.lockStaleSec * 1000) {
        ports.log(`TSC_SLOT refused kind=${kind} owner=${holder.owner} reason=lock-stuck holder="${lockedBy.shown}"`);
        return { ok: false, why: `lock-stuck: ledger lock held by ${lockedBy.shown}`, waitedMs: ports.now() - started };
      }
    }
    const waited = ports.now() - started;
    if (waited >= waitSec * 1000) {
      ports.log(`TSC_SLOT refused kind=${kind} owner=${holder.owner} reason=no-free-slot why="${lastWhy}" waited=${Math.round(waited / 1000)}s`);
      return { ok: false, why: `no-free-slot: ${lastWhy}`, waitedMs: waited };
    }
    if (!announced) { ports.log(`TSC_SLOT waiting kind=${kind} owner=${holder.owner} why="${lastWhy}"`); announced = true; }
    ports.sleep(policy.pollSec * 1000);
  }
}

export function releaseSlot(entry: SlotEntry, ports: SlotPorts, policy: TscRadiusPolicy['slots']): void { changeSlot(entry, null, ports, policy); }

/** Rewrite one row of the ledger · null = take it out. */
export function changeSlot(entry: SlotEntry, change: Partial<SlotEntry> | null, ports: SlotPorts, policy: TscRadiusPolicy['slots']): void {
  const deadline = ports.now() + policy.lockStaleSec * 1000;
  while (!ports.lock()) {
    // Protected entries require operator recovery if the release cannot take the lock.
    if (ports.now() >= deadline) { ports.log(`TSC_SLOT release-skipped id=${entry.id} (lock busy · ${entry.retainOnOwnerDeath ? 'operator recovery required' : 'retained until holder exits'})`); return; }
    ports.sleep(200);
  }
  try {
    ports.write(ports.read().flatMap((e) => e.id !== entry.id ? [e] : change ? [{ ...e, ...change }] : []));
    if (!change && entry.lane && entry.server && ports.heavyReceipt) ports.heavyReceipt({ server: entry.server, timestamp: ports.now(), jobType: entry.lane === 'web-build' ? 'web-build' : 'full-type-check', lockOwner: entry.lane, oppositeLane: entry.oppositeLane ?? (entry.lane === 'gate-desk' ? 'manual-tool' : 'gate-desk'), oppositeLaneVisible: entry.oppositeLaneVisible === true, state: 'released' });
  }
  finally { ports.unlock(); }
}
