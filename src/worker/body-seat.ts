// HOST-MEMORY-LEDGER-BODIES (12-23). S: every server has one ledger of memory seats, and only type checks used it. C: each fleet batch read the
// free memory alone, so batches that started together all saw the same free memory, and a type check found none left. Q: who may start a body
// here now? A: a subagent or child harness takes a seat of its size in that same ledger before it starts, and gives it back when it was seen to end.
// A body leaves room for one type check, so a check run inside a body never waits for bodies.
// 세 얼굴: 관측 = `body-seat` taken, body, released, left, ledger-unreadable / 판단 = the ledger's own numbers and resource-readiness.yaml body_gib /
// 수복 = no seat in time sends the goal to another host; a dead batch's seat goes at the next claim after its bodies are gone; no ledger = the body starts as before.
// HQ turns it on per host: `eln world host set <host> --cap memory_seats=1`.
import { hostname } from 'node:os';
import { debug } from '../debug/log.js';
import { loadReadinessContract } from '../kit/host-readiness/contract.js';
import { KNOB, knobOf, liveKnobLookup, type KnobCarrier } from '../kit/resource-facts/cap-knobs.js';
import { BODY_SEAT, CHECK_SEAT, CHECK_SIZE, HAND_SEAT, acquireSlot, bodyCheckGb, changeSlot, effectiveReserveGb, type SlotEntry, type SlotPorts } from '../kit/tsc-radius/slot-ledger.js';
import type { TscRadiusPolicy } from '../kit/tsc-radius/index.js';
import { fileSlotPorts, hostBodySeats, hostMemory, keepHostBodySeats, loadTscRadiusPolicy } from '../kit/tsc-radius/live.js';

/** What HQ tells a batch it starts: the body sizes (JSON) or OFF. A batch that took them leaves HELD to whatever its bodies start. */
export const BODY_SEATS_ENV = 'ELANOUS_BODY_SEATS';
const OFF = 'off', HELD = 'held';

/** GiB of each body kind, and of one type check inside a body, on a host whose bodies take seats. A host that is off keeps its own numbers. */
const seatGib = (): Record<string, number> => {
  const p = loadReadinessContract().placement?.actions['fleet-goal'];
  return { ...p?.body_gib, ...(p?.check_gib ? { [CHECK_SIZE]: p.check_gib } : {}) };
};

/** What HQ adds to a batch it starts on `host`: the body sizes in force at HQ, or that the host's knob is off. */
export const bodySeatsEnv = (host: string, knobs: (host: string) => KnobCarrier | undefined = liveKnobLookup()): Record<string, string> =>
  ({ [BODY_SEATS_ENV]: knobOf(knobs(host), KNOB.memorySeats) === 1 ? JSON.stringify(seatGib()) : OFF });

/** The same for a launch that adds nothing on a host without seats. */
export function seatsOn(host: string): string | undefined {
  try { const said = bodySeatsEnv(host)[BODY_SEATS_ENV]; return said === OFF ? undefined : said; } catch { return undefined; }
}

export interface HeldSeat {
  /** The process group the body leads now: the seat stays as long as it lives, even if this batch is killed. */
  body(group: number | null): void;
  /** The body was seen to end. */
  release(): void;
  /** The body was not seen to end: its processes keep the seat, or this process when they are not known. */
  leave(): void;
}
export type SeatAnswer = ({ readonly ok: true } & HeldSeat) | { readonly ok: false; readonly why: string };
export interface BodySeats {
  /** MB a body of this kind takes when nothing better is known. */
  mb(kind: string): number;
  /** One try, no wait. `first` = when no body holds a seat here, this one starts even if the ledger is full. */
  take(ask: { readonly owner: string; readonly kind: string; readonly mb?: number; readonly first?: boolean; /** a hand tab or a check: the process that keeps the seat */ readonly holder?: { readonly pid: number; readonly is: typeof HAND_SEAT | typeof CHECK_SEAT } }): SeatAnswer;
}
const NO_LEDGER: SeatAnswer = { ok: true, body() {}, release() {}, leave() {} };

/** The sizes this batch must use · null = no seats. HQ's word comes first and stays beside the ledger; a batch started here by hand reads it
 *  there, then this host's own knob. A batch started inside a body asks for nothing: it must not wait while its parent holds a seat. */
function sizesHere(env: Readonly<Record<string, string | undefined>>, dir: string, knobs: () => (host: string) => KnobCarrier | undefined): Record<string, number> | null {
  const said = env[BODY_SEATS_ENV];
  if (said === HELD || (!said && env.ELANOUS_PARENT_WORKER_ID)) return null;
  if (said) return noteBodySeats(env, dir);
  const kept = hostBodySeats(dir);
  return kept !== undefined ? kept : knobOf(knobs()(hostname()), KNOB.memorySeats) === 1 ? seatGib() : null;
}

/** Keep what HQ said with this launch beside the ledger, for the processes that do not get its environment (a mission's worker). */
export function noteBodySeats(env: Readonly<Record<string, string | undefined>> = process.env, dir = loadTscRadiusPolicy().slots.dir): Record<string, number> | null {
  const said = env[BODY_SEATS_ENV];
  if (!said || said === HELD) return null;
  const sizes = said === OFF ? null : JSON.parse(said) as Record<string, number>;
  keepHostBodySeats(sizes, dir);
  return sizes;
}

/** The memory seats of this host for one batch · null = the batch starts its bodies as before. */
export function takeBodySeats(env: Record<string, string | undefined> = process.env, deps: { readonly slots?: TscRadiusPolicy['slots']; readonly ports?: SlotPorts;
  readonly knobs?: (host: string) => KnobCarrier | undefined } = {}): BodySeats | null {
  let told: Record<string, number> | null = null;
  try { told = sizesHere(env, (deps.slots ?? loadTscRadiusPolicy().slots).dir, () => deps.knobs ?? liveKnobLookup()); }
  catch (error) { debug.log('body-seat', 'sizes-unreadable', { error: String(error) }, { level: 'warn' }); }
  if (!told) return null;
  const sizes = told;
  env[BODY_SEATS_ENV] = HELD;
  const mb = (kind: string) => (sizes[kind] ?? 0) * 1024;
  return {
    mb,
    take(ask) {
      try {
        const slots = deps.slots ?? loadTscRadiusPolicy().slots, ports = deps.ports ?? fileSlotPorts(slots, line => debug.log('body-seat', 'ledger', { line }), true);
        const mem = ports.memory(), room = mem.totalGb - effectiveReserveGb(mem, slots);
        const keep = bodyCheckGb(sizes, mem, slots); // stays free for a check inside a body
        const size = (ask.mb || mb(ask.kind)) / 1024;
        if (!size) throw new Error(`no size for ${ask.kind}`);
        // larger than the host allows: it asks for all of it, so it runs alone
        const kind = `${ask.holder?.is ?? BODY_SEAT}${ask.kind}` as const;
        const holder = { pid: ask.holder?.pid ?? process.pid, owner: ask.owner, gb: Math.min(size, room - keep), keepGb: keep, ...(ask.first ? { firstOf: BODY_SEAT } : {}) };
        let got = acquireSlot(kind, holder, ports, slots, 0);
        // the slot ledger lock is held by another writer for a moment: retry briefly instead of failing the ask
        for (let i = 0; i < 5 && !got.ok && got.why.endsWith('ledger lock busy'); i += 1) { ports.sleep(100); got = acquireSlot(kind, holder, ports, slots, 0); }
        if (!got.ok) { if (got.why.endsWith('ledger lock busy')) throw new Error(got.why); return { ok: false, why: got.why }; }
        const { entry } = got;
        debug.log('body-seat', 'taken', { owner: ask.owner, kind: ask.kind, gb: entry.gb, first: !!ask.first });
        const change = (event: string, to: Partial<SlotEntry> | null) => {
          try { changeSlot(entry, to, ports, slots); debug.log('body-seat', event, { owner: ask.owner, gb: entry.gb, group: to?.group }); return true; }
          catch (error) { debug.log('body-seat', 'ledger-unreadable', { owner: ask.owner, error: String(error) }, { level: 'warn' }); return false; }
        };
        let group: number | null = null;
        return { ok: true,
          body(now) { if (now && now !== group && change('body', { group: now, groupIdentity: ports.identity?.(now) })) group = now; },
          release: () => void change('released', null),
          leave: () => void change('left', group ? { left: true } : {}) };
      } catch (error) {
        debug.log('body-seat', 'ledger-unreadable', { owner: ask.owner, error: String(error) }, { level: 'warn' });
        return NO_LEDGER;
      }
    },
  };
}

/** Wait for a seat: null = the time is over or the batch was stopped. At the end the first body of a host starts without room in the ledger when
 *  `canRun` still finds memory, so a server full of checks does not leave the fleet with nothing. */
export async function waitForSeat(seats: BodySeats, ask: Parameters<BodySeats['take']>[0], w: {
  readonly now: () => number; readonly maxMs: number; readonly tickMs: number; readonly sleep: (ms: number) => Promise<void>;
  readonly stopped: () => boolean; readonly canRun: () => boolean; readonly say: (why: string) => void;
}): Promise<HeldSeat | { readonly why: string }> {
  const until = w.now() + w.maxMs;
  for (;;) {
    const last = w.now() >= until, got = seats.take({ ...ask, first: last && w.canRun() });
    if (got.ok) return got;
    if (last || w.stopped()) return { why: got.why };
    w.say(got.why);
    // wait one tick (never past the deadline) before asking for a seat again
    await w.sleep(Math.max(1, Math.min(w.tickMs, until - w.now())));
  }
}

/** How a mission says that it ended before its agent started. */
export const NO_SEAT = /^(?:Error: )?slot-timeout: no memory seat /;

/** The seat of one mission, taken by its worker: the worker leads the process group of its agent. Null = this host has no seats. */
export async function missionSeat(missionId: string, stopped: () => boolean, deps: { readonly seats?: BodySeats | null; readonly wait?: { readonly maxMs: number; readonly tickMs: number };
  readonly sleep?: (ms: number) => Promise<void>; readonly now?: () => number } = {}): Promise<HeldSeat | null> {
  const seats = deps.seats === undefined ? takeBodySeats() : deps.seats;
  if (!seats) return null;
  const now = deps.now ?? Date.now;
  let wait = deps.wait;
  if (!wait) {
    const w = (await import('./fleet-batch.js')).loadFleetBatchPolicy().slotWait;
    wait = { maxMs: (w?.maxMin ?? 0) * 60_000, tickMs: (w?.remeasureSec ?? 1) * 1000 }; // not-policy: unit conversion
  }
  // the default clock of the seat wait: one tick at a time, never past the policy's slot_wait
  const got = await waitForSeat(seats, { owner: `mission:${missionId}`, kind: 'codex-mission' }, { ...wait, now, sleep: deps.sleep ?? (ms => new Promise(done => setTimeout(done, ms))), stopped,
    canRun: () => { try { return hostMemory().availableGb * 1024 >= seats.mb('codex-mission'); } catch { return false; } },
    say: why => debug.log('body-seat', 'waiting', { owner: `mission:${missionId}`, why }) });
  if (!('release' in got)) throw new Error(`slot-timeout: no memory seat on ${hostname()} within ${Math.round(wait.maxMs / 60_000)} min: ${got.why}`);
  got.body(process.pid);
  return got;
}

/** A hand tab asks before it becomes its agent · null = it may start. */
export function handSeatRefusal(ask: { readonly owner: string; readonly kind: string; readonly mb: number; readonly pid: number }, env: NodeJS.ProcessEnv = process.env,
  deps: Parameters<typeof takeBodySeats>[1] = {}): string | null {
  const got = takeBodySeats(env, deps)?.take({ owner: ask.owner, kind: ask.kind, mb: ask.mb, holder: { pid: ask.pid, is: HAND_SEAT } });
  return got && !got.ok ? got.why : null;
}

/** A landing or pregate check waits for its seat before it starts · null = it may start, a sentence = the time is over and another server is asked. */
export async function checkSeatRefusal(ask: { readonly owner: string; readonly kind: string; readonly mb: number; readonly pid: number; readonly waitMs: number; readonly tickMs: number },
  // the default clock of the seat wait: one tick at a time, never past slots.wait_sec
  env: NodeJS.ProcessEnv = process.env, deps: Parameters<typeof takeBodySeats>[1] = {}, sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms))): Promise<string | null> {
  const seats = takeBodySeats(env, deps);
  if (!seats) return null;
  const got = await waitForSeat(seats, { owner: ask.owner, kind: ask.kind, mb: ask.mb, holder: { pid: ask.pid, is: CHECK_SEAT } }, { now: Date.now, sleep, maxMs: ask.waitMs, tickMs: ask.tickMs,
    stopped: () => { try { process.kill(ask.pid, 0); return false; } catch { return true; } }, canRun: () => false, say: () => {} });
  return 'release' in got ? null : got.why;
}
