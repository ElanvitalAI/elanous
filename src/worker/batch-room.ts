// BATCH-ROOM (BATCH-MEMORY-STOP-AND-SHORT-ROOM, 12-22). S: a goal batch counts memory and places when it starts bodies, not while they run.
// C: with a longer body time (work-limits.yaml body_wall_min) a few long bodies would hold every place of a server, and one body that
// grows would take the others down with it. Q: who gives way? A: ① past the batch's own time only some bodies go on while all places are
// taken; the others end at that time, as before. ② When free memory falls under a floor, the largest body ends and its goal goes back to
// the queue; the others live.
// 세 얼굴: 관측 = `fleet-batch` memory-stop, memory-low, long-body / 판단 = worker-fleet.yaml batch.room / 수복 = the goal runs again once.
import { debug } from '../debug/log.js';
import { workLimits, type WorkLimits } from './work-limits.js';

export interface BatchRoomPolicy {
  /** Percent of the places that bodies past the batch's own time may hold. */
  readonly longPercent: number;
  /** Free memory (MiB) under which a body ends. */
  readonly memoryFloorMb: number;
  /** A body known to hold less than this is never the one that ends: it would free nothing. */
  readonly memoryBodyMb: number;
  readonly checkSec: number;
}

/** What HQ sent with the launch, or this host's own number. */
export const batchRoomPolicy = (own: BatchRoomPolicy, limits: WorkLimits = workLimits()): BatchRoomPolicy =>
  ({ ...own, longPercent: limits.batch_long_percent ?? own.longPercent, memoryFloorMb: limits.batch_memory_floor_mb ?? own.memoryFloorMb });

export const MEMORY_STOP = 'memory';
/** A goal whose body gave way for memory and is gone · `mb` = what it held, null = not known. Null = it ended for another reason. */
export const memoryStopOf = (e: { readonly state: string; readonly summary: string }): { mb: number | null } | null =>
  e.state === 'stopped' && e.summary.startsWith(`${MEMORY_STOP}: `) && !e.summary.includes('stop refused') ? { mb: Number(/this body held (\d+) MB/.exec(e.summary)?.[1] ?? NaN) || null } : null;

interface Body { readonly startedAt: number; long: boolean; leaving: boolean; stopping: string | null }

export class BatchRoom {
  private readonly bodies = new Map<string, Body>();
  private checkedAt = -Infinity;
  private checking: Promise<void> | null = null;
  private stopped = false;
  private places: number;
  constructor(private readonly o: {
    readonly policy: BatchRoomPolicy; readonly places: number; readonly ownMs: number; readonly now: () => number;
    /** null = this host's memory is not known here. */
    readonly freeMb: () => number | null; readonly sizeMb: (id: string) => Promise<number | null>;
  }) { this.places = o.places; }

  enter(id: string): void { this.bodies.set(id, { startedAt: this.o.now(), long: false, leaving: false, stopping: null }); }
  /** A batch that started without room and got some later has more places than it was made with. */
  widen(places: number): void { this.places = Math.max(this.places, places); }
  /** The host needs a moment to get a stopped body's memory back: the next check waits its full time. */
  leave(id: string): void { if (this.bodies.get(id)?.stopping) this.checkedAt = this.o.now(); this.bodies.delete(id); }

  /** May this body go on past the batch's own time? Asked again at every look: a place that was free can be taken later. While all places
   *  are taken, the bodies that ran longest keep the share for long ones, and another one ends. One at a time: its place is free then. */
  mayGoOn(id: string): boolean {
    const body = this.bodies.get(id);
    const over = (b: Body) => this.o.now() - b.startedAt >= this.o.ownMs;
    if (!body || !over(body)) return true;
    if (body.leaving) return false;
    const staying = [...this.bodies.values()].filter(b => !b.leaving && !b.stopping); // in the order they started
    const ahead = staying.slice(0, Math.max(0, staying.indexOf(body))).filter(over).length;
    if (staying.length >= this.places && ahead >= Math.floor(this.places * this.o.policy.longPercent / 100)) { body.leaving = true; return false; }
    if (!body.long) debug.log('fleet-batch', 'long-body', { body: id, long: ahead + 1, places: this.places });
    body.long = true;
    return true;
  }

  /** Why this body must end for memory, or null. One body at a time: the next look comes after it has gone. */
  async memoryStop(id: string): Promise<string | null> {
    if (!this.checking && this.o.now() - this.checkedAt >= this.o.policy.checkSec * 1000 && ![...this.bodies.values()].some(b => b.stopping)) {
      this.checkedAt = this.o.now();
      this.checking = this.pick().finally(() => { this.checking = null; });
    }
    await this.checking;
    return this.bodies.get(id)?.stopping ?? null;
  }

  private async pick(): Promise<void> {
    const free = this.o.freeMb();
    if (free === null || free >= this.o.policy.memoryFloorMb) return;
    const sizes = await Promise.all([...this.bodies].map(async ([id, body]) => ({ id, body, mb: await this.o.sizeMb(id).catch(() => null) })));
    const large = sizes.filter(s => s.mb === null || s.mb >= this.o.policy.memoryBodyMb), unknown = large.some(s => s.mb === null);
    // One body not measured = nobody can say which is the largest: the newest one goes, because it loses the least work.
    const [first] = large.sort((a, b) => (unknown ? 0 : b.mb! - a.mb!) || b.body.startedAt - a.body.startedAt);
    if (!first) { debug.log('fleet-batch', 'memory-low', { freeMb: free, bodies: sizes.map(({ id, mb }) => ({ id, mb })) }, { level: 'warn' }); return; }
    first.body.stopping = `${MEMORY_STOP}: ${Math.round(free)} MB free, under ${this.o.policy.memoryFloorMb} MB; this body held ${first.mb === null ? 'an unknown amount' : `${Math.round(first.mb)} MB${unknown ? '' : ', the most'}`}`;
    this.stopped = true;
    debug.log('fleet-batch', 'memory-stop', { body: first.id, freeMb: free, mb: first.mb, bodies: sizes.length }, { level: 'warn' });
  }

  /** After a memory stop: is there room for one more body? Always, when none runs. */
  roomFor(bodyMb: number): boolean {
    if (!this.stopped || this.bodies.size === 0) return true;
    const free = this.o.freeMb();
    return free === null || free >= this.o.policy.memoryFloorMb + bodyMb;
  }
}
