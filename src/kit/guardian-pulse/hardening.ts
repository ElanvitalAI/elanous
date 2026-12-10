// GUARDIAN pulse SPOF hardening (LAND-REPAIR-40385-2 / #40385):
//   1. Policy defaults: resolveGuardianPolicy falls back to agent.yaml-backed defaults when config is missing or unreadable.
//   2. Ledger-outage queue: resilientLedger grants locally via memorySpawnLedger and queues opens/closes onto disk/memory
//      when the primary lease ledger is down, then reconciles queued operations in order when the primary recovers.
//   3. Lease-versus-fuel conflict: resolveCapacityConflict lets release cut windows / P0 work win over fuel scarcity, and
//      holds non-urgent scale-up when fuel accounts are >= 90%.
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gp } from '../../guardian-agent/def.js';
import type { SpawnLedger, SpawnLine } from '../../guardian-agent/subagents.js';
import { orphanMinAgeMs } from '../reap/index.js';

// Source: ms-per-hour unit conversion
const MS_PER_HOUR = 3_600_000;

export interface GuardianPolicy {
  readonly headroom: number;
  readonly scaleRatio: number;
  readonly scaleHeadroom: number;
  readonly orphanMinAgeH: number;
  readonly source: 'code' | 'res-policy';
}

export function guardianPolicyDefaults(): GuardianPolicy {
  return {
    headroom: gp('host_load_per_cpu_max'),
    scaleRatio: gp('scale_ratio'),
    scaleHeadroom: gp('scale_headroom'),
    orphanMinAgeH: orphanMinAgeMs / MS_PER_HOUR,
    source: 'code',
  };
}

/** Merge named policy overrides over YAML/code defaults; unreadable or invalid values never stop the pulse. */
export function resolveGuardianPolicy(read: () => Partial<Record<keyof GuardianPolicy, unknown>> | null): GuardianPolicy {
  let raw: Partial<Record<keyof GuardianPolicy, unknown>> | null = null;
  try { raw = read(); } catch { raw = null; }
  const defaults = guardianPolicyDefaults();
  if (!raw || typeof raw !== 'object') return defaults;
  const num = (k: 'headroom' | 'scaleRatio' | 'scaleHeadroom' | 'orphanMinAgeH'): number => {
    const v = raw![k];
    // Source: positive finite threshold check (PR #40385)
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : defaults[k];
  };
  return {
    headroom: num('headroom'),
    scaleRatio: num('scaleRatio'),
    scaleHeadroom: num('scaleHeadroom'),
    orphanMinAgeH: num('orphanMinAgeH'),
    source: 'res-policy',
  };
}

export type QueuedOp = { readonly kind: 'open' | 'close'; readonly line: SpawnLine; readonly outcome?: string; readonly at?: string };

export interface LocalQueue {
  push(op: QueuedOp): void;
  read(): QueuedOp[];
  write(rest: readonly QueuedOp[]): void;
  withLock?<T>(run: (queue: LocalQueue) => T): T;
}

export function memoryQueue(): LocalQueue {
  let ops: QueuedOp[] = [];
  const q: LocalQueue = {
    push: (op) => { ops.push(op); },
    read: () => [...ops],
    write: (rest) => { ops = [...rest]; },
    withLock: (run) => run(q),
  };
  return q;
}

/** File-backed outage queue at `<stateRoot>/loop-agents/guardian/lease-queue.jsonl` (skips torn lines). */
export function fileQueue(stateRoot: string): LocalQueue {
  const path = join(stateRoot, 'loop-agents', 'guardian', 'lease-queue.jsonl');
  const lockPath = `${path}.lock`;
  const readAll = (): QueuedOp[] => {
    if (!existsSync(path)) return [];
    const out: QueuedOp[] = [];
    for (const raw of readFileSync(path, 'utf8').split('\n')) {
      const t = raw.trim();
      if (!t) continue;
      try {
        const parsed = JSON.parse(t) as Partial<QueuedOp>;
        if ((parsed.kind === 'open' || parsed.kind === 'close') && parsed.line && typeof parsed.line.id === 'string' && typeof parsed.line.agent === 'string') {
          out.push(parsed as QueuedOp);
        }
      } catch { /* skip corrupt JSONL line */ }
    }
    return out;
  };
  const writeAll = (rest: readonly QueuedOp[]): void => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, rest.map(op => JSON.stringify(op)).join('\n') + (rest.length ? '\n' : ''));
    renameSync(tmp, path);
  };
  const withLock = <T>(run: (q: LocalQueue) => T): T => {
    mkdirSync(dirname(lockPath), { recursive: true });
    let acquired = false;
    try {
      const fd = openSync(lockPath, 'wx');
      acquired = true;
      closeSync(fd);
    } catch { /* best-effort lock if contention */ }
    try { return run(q); } finally { if (acquired) try { unlinkSync(lockPath); } catch { /* ignore */ } }
  };
  const q: LocalQueue = {
    push: (op) => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, `${JSON.stringify(op)}\n`); },
    read: readAll,
    write: writeAll,
    withLock,
  };
  return q;
}

const grantKey = (line: SpawnLine): string => line.grantId ?? JSON.stringify([line.id, line.at, line.by, line.resource]);
const grantWhy = (line: SpawnLine): string => `${line.why} (granted locally ${line.at} during ledger outage)`;

/** Wrap a primary SpawnLedger with local-grant fallback + ordered outage queue reconciliation. */
export function resilientLedger(primary: SpawnLedger, local: SpawnLedger, queue: LocalQueue): SpawnLedger & { reconcile(): number; degraded(): boolean } {
  let degraded = false;
  const mapped = (line: SpawnLine): SpawnLine | undefined =>
    primary.findGrant?.(grantKey(line))
    ?? primary.openLines().find(l => l.agent === line.agent && l.why === grantWhy(line) && (!l.grantId || l.grantId === grantKey(line)));
  const closePrimary = (line: SpawnLine, outcome: string, at: string): void => {
    if (!primary.getLine?.(line.id)?.closedAt) primary.close(line, outcome, at);
  };
  const locked = <T>(run: (q: LocalQueue) => T): T => (queue.withLock ? queue.withLock(run) : run(queue));

  return {
    open(input) {
      try {
        const line = primary.open(input);
        degraded = false;
        return line;
      } catch {
        degraded = true;
        const line = local.open({ ...input, grantId: randomUUID() });
        queue.push({ kind: 'open', line });
        return line;
      }
    },
    close(line, outcome, at) {
      locked((q) => {
        const key = grantKey(line);
        const pendingOpen = q.read().some(op => op.kind === 'open' && grantKey(op.line) === key);
        try {
          if (pendingOpen) throw new Error('local grant awaiting reconciliation');
          const target = line.grantId ? mapped(line) : line;
          if (!target) throw new Error('local grant has no primary line');
          closePrimary(target, outcome, at);
        } catch {
          degraded = true;
          if (pendingOpen || line.grantId) {
            try { local.close(line, outcome, at); } catch { /* ignore */ }
          }
          q.push({ kind: 'close', line: pendingOpen ? { ...line, grantId: key } : line, outcome, at });
        }
      });
    },
    openLines() {
      try { return primary.openLines(); }
      catch { degraded = true; return local.openLines(); }
    },
    degraded: () => degraded,
    reconcile() {
      return locked((q) => {
        const ops = q.read();
        if (!ops.length) return 0;
        const pendingOpens = new Set(ops.filter(op => op.kind === 'open').map(op => grantKey(op.line)));
        const resolved = new Map<string, SpawnLine>();
        const remaining: QueuedOp[] = [];
        let done = 0;
        for (const op of ops) {
          const key = grantKey(op.line);
          if (op.kind === 'close' && pendingOpens.has(key)) {
            remaining.push(op);
            continue;
          }
          try {
            if (op.kind === 'open') {
              const line = mapped(op.line) ?? primary.open({
                agent: op.line.agent, by: op.line.by, why: grantWhy(op.line),
                resource: op.line.resource, ttlMin: op.line.ttlMin, at: op.line.at, grantId: key,
              });
              resolved.set(key, line);
              pendingOpens.delete(key);
              try { local.close(op.line, `reconciled to ${line.id}`, op.line.at); } catch { /* ignore */ }
            } else {
              const target = resolved.get(key) ?? (op.line.grantId ? mapped(op.line) : op.line);
              if (!target) throw new Error(`missing primary line for close ${op.line.id}`);
              closePrimary(target, op.outcome ?? 'reconciled close', op.at ?? op.line.at);
            }
            done++;
          } catch {
            remaining.push(op);
          }
        }
        q.write(remaining);
        return done;
      });
    },
  };
}

export interface CapacityConflictInput {
  readonly scaleWanted: boolean;
  readonly fuelLow: boolean;
  readonly cutWindow: boolean;
  readonly p0Ready: number;
}

/** Resolve lease-versus-fuel contention: cut window or P0 ready work beats budget; otherwise fuel scarcity holds scale-up. */
export function resolveCapacityConflict(input: CapacityConflictInput): { winner: 'capacity' | 'budget'; why: string } {
  if (!input.scaleWanted) return { winner: 'capacity', why: 'no scale requested' };
  // Source: PR #40385 lease-versus-fuel contract (at least one P0 item triggers capacity override)
  if (input.cutWindow || input.p0Ready > 0) {
    return { winner: 'capacity', why: input.cutWindow ? 'release cut window active' : `P0 ready backlog (${input.p0Ready})` };
  }
  if (input.fuelLow) return { winner: 'budget', why: 'fuel account low without cut window or P0 urgency' };
  return { winner: 'capacity', why: 'fuel headroom healthy' };
}
