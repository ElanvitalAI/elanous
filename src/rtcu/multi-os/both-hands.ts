import { createHash } from 'node:crypto';
import type { MacWatch } from './ask-guest.js';
import { yieldToPerson, type YieldToPersonCard } from './yield-to-person.js';

/** A dependency names the exact bytes the downstream part is allowed to consume. */
export interface BothHandsPart {
  id: string;
  hand: 'windows' | 'mac';
  dependsOn?: { id: string; sha256: string };
}
export interface BothHandsRow {
  id: string;
  hand: BothHandsPart['hand'];
  status: 'done' | 'failed' | 'blocked' | 'stopped';
  startedAt: number | null;
  endedAt: number | null;
  why: string;
}
export interface BothHandsPorts {
  windows(part: BothHandsPart, input: Buffer | undefined, signal: AbortSignal): Promise<Buffer>;
  mac(part: BothHandsPart, input: Buffer | undefined, signal: AbortSignal): Promise<Buffer>;
  now(): number;
  signal: AbortSignal;
  handSignals?: Partial<Record<BothHandsPart['hand'], AbortSignal>>;
  macWatch?: Pick<MacWatch, 'personActive' | 'front'>;
  macYield?: {
    wait?: (ms: number) => Promise<void>;
    focusWindow?: (front: string) => boolean | Promise<boolean>;
    goOn?: () => boolean | Promise<boolean>;
    onCard?: (card: YieldToPersonCard) => void | Promise<void>;
    quietMs?: number;
    maxWaitMs?: number;
  };
}

/** Schedule independent hands together; never run two parts on the same hand at once.
 * Ports own device isolation, stopping, and (for a linked guest) verified rollback.
 */
export async function runBothHands(parts: readonly BothHandsPart[], ports: BothHandsPorts): Promise<BothHandsRow[]> {
  const byId = new Map<string, BothHandsPart>();
  for (const part of parts) {
    if (!part.id || byId.has(part.id)) throw Error(`Expected unique nonempty part id; observed ${JSON.stringify(part.id)}`);
    if (part.hand !== 'mac' && part.hand !== 'windows') throw Error(`Expected mac or windows hand; observed ${String(part.hand)}`);
    byId.set(part.id, part);
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  function validate(part: BothHandsPart): void {
    if (visiting.has(part.id)) throw Error(`Expected an acyclic plan; observed a cycle at ${part.id}`);
    if (visited.has(part.id)) return;
    visiting.add(part.id);
    if (part.dependsOn) {
      const upstream = byId.get(part.dependsOn.id);
      if (!upstream) throw Error(`Expected dependency ${part.dependsOn.id}; observed no such part`);
      if (!/^[a-f0-9]{64}$/.test(part.dependsOn.sha256)) throw Error(`Expected a lowercase SHA-256 digest for ${part.id}; observed ${part.dependsOn.sha256}`);
      validate(upstream);
    }
    visiting.delete(part.id); visited.add(part.id);
  }
  parts.forEach(validate);
  const rows = new Map<string, BothHandsRow>();
  const results = new Map<string, Buffer>();
  const tasks = new Map<string, Promise<void>>();
  const locks = new Map<BothHandsPart['hand'], Promise<void>>();
  function schedule(part: BothHandsPart): Promise<void> {
    const existing = tasks.get(part.id);
    if (existing) return existing;
    const task = (async () => {
      if (part.dependsOn) await schedule(byId.get(part.dependsOn.id)!);
      const handSignal = ports.handSignals?.[part.hand];
      const signal = handSignal ? AbortSignal.any([ports.signal, handSignal]) : ports.signal;
      const row: BothHandsRow = { id: part.id, hand: part.hand, status: 'blocked', startedAt: null, endedAt: null, why: '' };
      rows.set(part.id, row);
      if (signal.aborted) { row.status = 'stopped'; row.why = 'Expected an active run; observed stop'; return; }
      let input: Buffer | undefined;
      if (part.dependsOn) {
        const value = results.get(part.dependsOn.id);
        if (!value) { row.why = `Expected result from ${part.dependsOn.id}; observed no successful result`; return; }
        const actual = createHash('sha256').update(value).digest('hex');
        if (actual !== part.dependsOn.sha256) { row.why = `Expected digest ${part.dependsOn.sha256}; observed ${actual}`; return; }
        input = Buffer.from(value);
      }
      const previous = locks.get(part.hand) ?? Promise.resolve();
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      locks.set(part.hand, held);
      await previous;
      try {
        if (signal.aborted) { row.status = 'stopped'; row.why = 'Expected an active run; observed stop'; return; }
        if (part.hand === 'mac' && ports.macWatch) {
          const permission = await yieldToPerson({
            watch: ports.macWatch,
            now: ports.now,
            ...ports.macYield,
          });
          if (!permission.allowed) {
            row.why = permission.reason;
            return;
          }
        }
        // The safety gate can yield while a targeted or emergency stop arrives.
        if (signal.aborted) { row.status = 'stopped'; row.why = 'Expected an active run; observed stop'; return; }
        row.startedAt = ports.now();
        try {
          const output = await ports[part.hand](part, input, signal);
          if (signal.aborted) { row.status = 'stopped'; row.why = 'Expected a completed run; observed stop'; }
          else if (!Buffer.isBuffer(output)) { row.status = 'failed'; row.why = 'Expected result bytes; observed a non-buffer result'; }
          else { results.set(part.id, Buffer.from(output)); row.status = 'done'; row.why = 'Completed'; }
        } catch (error) {
          row.status = signal.aborted ? 'stopped' : 'failed';
          row.why = `Expected a completed part; observed ${error instanceof Error ? error.message : 'hand failure'}`;
        } finally { row.endedAt = ports.now(); }
      } finally { if (locks.get(part.hand) === held) locks.delete(part.hand); release(); }
    })();
    tasks.set(part.id, task);
    return task;
  }
  await Promise.all(parts.map(schedule));
  return parts.map(part => rows.get(part.id)!);
}
