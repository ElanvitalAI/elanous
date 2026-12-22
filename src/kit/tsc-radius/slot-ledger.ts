import type { SlotKind, TscRadiusPolicy } from './index.js';

export interface SlotEntry { id: string; pid: number; kind: SlotKind; gb: number; startedAt: number; owner: string; processIdentity?: string; retainOnOwnerDeath?: true }
export interface HostMemory { totalGb: number; availableGb: number }
export type SlotVerdict = { ok: true; why: string; capGb: number; usedGb: number } | { ok: false; why: string; capGb: number; usedGb: number; never?: true };

/** Legacy ports use lease expiry; identity-aware ports retain uncertain holders and reclaim only a proven reused PID. */
export function liveEntries(entries: readonly SlotEntry[], now: number, alive: (pid: number) => boolean, policy: TscRadiusPolicy['slots'], identity?: (pid: number) => string | undefined): SlotEntry[] {
  return entries.filter((e) => {
    // A dead or reused launcher PID says nothing about surviving compiler descendants — inside the lease.
    // TSC-SLOT-LEAK-RECLAIM (12-09 22:5x KST · TRAIN-MERGE-STALL-1209): «protected forever» leaked every killed / rebooted
    // launcher's slot (macOS has no /proc identity): minim5 held 41 of 48 GB for pids dead since before its boot · msb1 167 GB ·
    // every train tsc shard waited the full wait_sec → no-free-slot → re-host (≈18 min per train · 2 merges/h). A compiler
    // descendant is bounded by its runner's timeout (≤ lease), so past the lease a protected entry is the plain rule below.
    if (e.retainOnOwnerDeath && now - e.startedAt < policy.leaseSec[e.kind] * 1000) return true;
    if (!alive(e.pid)) return false;
    if (now - e.startedAt < policy.leaseSec[e.kind] * 1000) return true;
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
export function admitSlot(kind: SlotKind, live: readonly SlotEntry[], mem: HostMemory, policy: TscRadiusPolicy['slots'], need = policy.gb[kind]): SlotVerdict {
  const reserve = effectiveReserveGb(mem, policy);
  const capGb = mem.totalGb - reserve;
  const usedGb = live.reduce((sum, e) => sum + e.gb, 0);
  const shown = Math.round(reserve * 10) / 10;
  if (need > capGb) return { ok: false, never: true, why: `never-fits: ${kind} ${need} GB > ${Math.floor(capGb)} GB (MemTotal ${Math.floor(mem.totalGb)} − reserve ${shown})`, capGb, usedGb };
  if (usedGb + need > capGb) return { ok: false, why: `ledger full: ${live.length} running ≈ ${usedGb} GB + ${kind} ${need} GB > ${Math.floor(capGb)} GB`, capGb, usedGb };
  if (mem.availableGb - reserve < need) return { ok: false, why: `mem available ${Math.floor(mem.availableGb)} GB − ${shown} reserve < ${kind} ${need} GB`, capGb, usedGb };
  return { ok: true, why: `${kind} ${need} GB · ${usedGb + need}/${Math.floor(capGb)} GB`, capGb, usedGb };
}

export interface SlotPorts {
  now(): number;
  alive(pid: number): boolean;
  identity?(pid: number): string | undefined;
  /** Real compiler launchers can outlive their parent; retain their reservation after parent death. */
  retainOnOwnerDeath?: true;
  memory(): HostMemory;
  /** Exclusive ledger lock: true = held. Live ports move a dead holder's lock aside; a live holder's is never broken. */
  lock(): boolean;
  unlock(): void;
  /** Who holds the lock now. `id` changes with every new holder. */
  lockHolder?(): { id: string; shown: string } | null;
  read(): SlotEntry[];
  write(entries: SlotEntry[]): void;
  sleep(ms: number): void;
  log(line: string): void;
}

/** Two acquisitions by one process in the same millisecond must not share an id (release would drop both). */
let slotSeq = 0;

export type AcquireResult = { ok: true; entry: SlotEntry; waitedMs: number } | { ok: false; why: string; waitedMs: number };

/** Wait in the host queue until `kind` fits, then record it — or give up after `wait_sec` («no-free-slot»). A kind that can never fit
 *  this host (`never-fits`) is refused at once: 12-07 a 30 GB spot waited 600 s for a 14 GB .d.ts emit on every pregate. */
export function acquireSlot(kind: SlotKind, holder: { pid: number; owner: string; gb?: number }, ports: SlotPorts, policy: TscRadiusPolicy['slots'], waitSec = policy.waitSec): AcquireResult {
  const need = holder.gb ?? policy.gb[kind];
  const started = ports.now();
  let lastWhy = 'ledger lock busy';
  let announced = false;
  let blocked: { id: string; since: number } | null = null;
  for (;;) {
    if (ports.lock()) {
      blocked = null;
      try {
        const now = ports.now();
        const live = liveEntries(ports.read(), now, (pid) => ports.alive(pid), policy, ports.identity);
        const verdict = admitSlot(kind, live, ports.memory(), policy, need);
        if (verdict.ok) {
          const entry: SlotEntry = { id: `${holder.pid}-${now}-${++slotSeq}`, pid: holder.pid, kind, gb: need, startedAt: now, owner: holder.owner, processIdentity: ports.identity?.(holder.pid), retainOnOwnerDeath: ports.retainOnOwnerDeath };
          ports.write([...live, entry]);
          ports.log(`TSC_SLOT acquired kind=${kind} owner=${holder.owner} ${verdict.why} waited=${Math.round((now - started) / 1000)}s`);
          return { ok: true, entry, waitedMs: now - started };
        }
        if (live.length !== ports.read().length) ports.write(live);
        lastWhy = verdict.why;
        if (verdict.never) {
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

export function releaseSlot(entry: SlotEntry, ports: SlotPorts, policy: TscRadiusPolicy['slots']): void {
  const deadline = ports.now() + policy.lockStaleSec * 1000;
  while (!ports.lock()) {
    // Protected entries require operator recovery if the release cannot take the lock.
    if (ports.now() >= deadline) { ports.log(`TSC_SLOT release-skipped id=${entry.id} (lock busy · ${entry.retainOnOwnerDeath ? 'operator recovery required' : 'retained until holder exits'})`); return; }
    ports.sleep(200);
  }
  try { ports.write(ports.read().filter((e) => e.id !== entry.id)); }
  finally { ports.unlock(); }
}
