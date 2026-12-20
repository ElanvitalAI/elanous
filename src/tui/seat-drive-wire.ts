// SEAT-TUI-SINGLETON-PASSIVE — the TUI side of src/seat/seat-drive-lease.ts: boot decision, owner beat, `/seat` slash.
// Kept out of entry.ts so the decision is testable without a TTY.
import { detectSeat } from '../seat/seat-boot-preamble.js';
import {
  heldHand, passiveIdleMs, acquireSeatDrive, currentSeatDriver, defaultProcessAlive, inboxBeatHolder, isSameDriver, isSuccessor, readSeatDriveHolder, releaseSeatDrive, seatDriveLeasePath, seatPassiveBanner,
  SEAT_PASSIVE_ENV, startSeatDriveBeat, type SeatDriveDeps, type SeatDriveDecision, type SeatDriveHolder, type SeatDriver,
} from '../seat/seat-drive-lease.js';

export interface SeatDriveBoot {
  /** The seat this TUI was started for (before any passive marking), or null for a non-seat TUI. */
  readonly seat: string | null;
  readonly decision: SeatDriveDecision | null;
  readonly passive: boolean;
  readonly me: SeatDriver;
  /** Status chip while passive ('' otherwise). */
  readonly chip: string;
  readonly banner: string | null;
}

type Log = (event: string, data: Record<string, unknown>) => void;

/**
 * Decide owner/passive for this TUI. Clears a marker inherited from an earlier life (execve restart keeps env) before the
 * seat is read. Passive → marks process.env so the seat identity door answers «not a seat» for the rest of this process.
 * Fail-open: a missing policy or an I/O error keeps the old behaviour (owner without a lease) and is logged.
 */
export function bootSeatDrive(log: Log, deps: SeatDriveDeps & { cwd?: string; env?: NodeJS.ProcessEnv } = {}): SeatDriveBoot {
  const env = deps.env ?? process.env;
  delete env[SEAT_PASSIVE_ENV];
  const me = currentSeatDriver(env);
  const seat = detectSeat(deps.cwd ?? process.cwd(), env)?.seat ?? null;
  if (!seat) return { seat: null, decision: null, passive: false, me, chip: '', banner: null };
  let decision: SeatDriveDecision;
  try { decision = acquireSeatDrive(seat, me, deps); }
  catch (error) {
    // No lease decision (policy unreadable · lease I/O): fall back to the §2b inbox beat (90 s live rule of
    // loops/inbox-liveness.ts). Another live driver there → passive; none → drive as before (a seat must not go dark).
    const other = fallbackLiveInboxHolder(seat, me, deps);
    log('decide-failed', { seat, error: String(error).slice(0, 200), fallback: other ? 'passive' : 'owner-without-lease', holderPid: other?.pid ?? null });
    if (!other) return { seat, decision: null, passive: false, me, chip: '', banner: null };
    decision = { mode: 'passive', seat, reason: 'decide-failed', holder: other };
  }
  if (decision.mode === 'passive') {
    env[SEAT_PASSIVE_ENV] = seat;
    log('passive', { seat, reason: decision.reason, holderPid: decision.holder?.pid ?? null, holderPane: decision.holder?.nonce ?? null, pid: me.pid, pane: me.nonce });
    return { seat, decision, passive: true, me, chip: `⏸ PASSIVE · ${seat} driven elsewhere`, banner: seatPassiveBanner(seat, decision.holder) };
  }
  log('owner', { seat, took: decision.took, pid: me.pid, pane: me.nonce, previousPid: decision.previous?.pid ?? null, previousPane: decision.previous?.nonce ?? null });
  return { seat, decision, passive: false, me, chip: '', banner: null };
}

function fallbackLiveInboxHolder(seat: string, me: SeatDriver, deps: SeatDriveDeps): SeatDriveHolder | null {
  try {
    const root = deps.root ?? (require('../loops/msg-wake.js') as typeof import('../loops/msg-wake.js')).resolveSeatStateRoot();
    // The lease row first (a policy failure does not make the file unreadable), then the inbox beat.
    const leased = readSeatDriveHolder(seatDriveLeasePath(root, seat));
    if (leased && !isSameDriver(leased, me) && !isSuccessor(leased, me) && leased.host === me.host
      && (deps.processAlive ?? defaultProcessAlive)(leased.pid, leased.start)) return leased;
    const holder = inboxBeatHolder(root, seat);
    if (!holder || isSameDriver(holder, me) || isSuccessor(holder, me) || holder.host !== me.host) return null;
    const { inboxLiveness } = require('../loops/inbox-liveness.js') as typeof import('../loops/inbox-liveness.js');
    const beat = inboxLiveness({ ...holder, sessionId: 'x', startedAt: holder.acquiredAt }, { host: me.host }, (deps.now ?? Date.now)());
    return beat.state === 'live' && (deps.processAlive ?? defaultProcessAlive)(holder.pid, null) ? holder : null;
  } catch { return null; }
}

export interface SeatDriveRuntimePorts {
  readonly log: Log;
  readonly notice: (line: string) => void;
  /** Leave this TUI life and boot again in place (same pid) — comes back owner or passive by the lease. */
  readonly restart: () => void;
  /** Quit this TUI (a successor in the same pane already drives the seat). */
  readonly quit: () => void;
}

/** Owner beat: a lost lease means another driver took the seat — reboot into passive (or quit if it is our own pane). */
export function startOwnerBeat(boot: SeatDriveBoot, ports: SeatDriveRuntimePorts, deps: SeatDriveDeps = {}): { stop(): void; release(): void } {
  if (!boot.seat || boot.passive || boot.decision?.mode !== 'owner') return { stop() {}, release() {} };
  const seat = boot.seat;
  let handle: { stop(): void } = { stop() {} };
  try {
    handle = startSeatDriveBeat(seat, boot.me, (holder) => {
      const samePane = Boolean(holder?.nonce && holder.nonce === boot.me.nonce);
      ports.log('lost', { seat, holderPid: holder?.pid ?? null, holderPane: holder?.nonce ?? null, samePane });
      ports.notice(`⏸ Seat ${seat} was taken over by ${holder?.nonce ? `els pane ${holder.nonce}` : 'another TUI'} (pid ${holder?.pid ?? '?'}) — ${samePane ? 'closing this older copy' : 'restarting this tab as passive'}`);
      if (samePane) ports.quit(); else ports.restart();
    }, deps);
  } catch (error) { ports.log('beat-failed', { seat, error: String(error).slice(0, 200) }); }
  return {
    stop: () => { handle.stop(); },
    release: () => {
      handle.stop();
      try { if (releaseSeatDrive(seat, boot.me, deps)) ports.log('release', { seat, pid: boot.me.pid }); } catch { /* next boot judges it stale */ }
    },
  };
}

/** `/seat` · `/seat status` · `/seat takeover [force]` — lines for the chat; `restart` set when this TUI must reboot as owner. */
export function runSeatSlash(boot: SeatDriveBoot, args: readonly string[], deps: SeatDriveDeps & { root?: string } = {}): { lines: string[]; restart: boolean } {
  if (!boot.seat) return { lines: ['seat: this TUI is not a seat'], restart: false };
  const seat = boot.seat;
  const [verb = 'status', flag] = args;
  if (verb === 'status') {
    let holder: SeatDriveHolder | null = null;
    try {
      const { resolveSeatStateRoot } = require('../loops/msg-wake.js') as typeof import('../loops/msg-wake.js');
      holder = readSeatDriveHolder(seatDriveLeasePath(deps.root ?? resolveSeatStateRoot(), seat));
    } catch { /* unreadable */ }
    const mine = holder && holder.pid === boot.me.pid && holder.host === boot.me.host;
    return { lines: [`seat ${seat}: this tab is ${boot.passive ? 'passive' : 'the driver'}`
      + ` · lease ${holder ? `pid ${holder.pid}${holder.nonce ? ` · pane ${holder.nonce}` : ''} · beat ${holder.beatAt}${mine ? ' (this tab)' : ''}` : 'none'}`], restart: false };
  }
  if (verb !== 'takeover') return { lines: ['usage: /seat [status] · /seat takeover [force]'], restart: false };
  if (!boot.passive) return { lines: [`seat ${seat}: this tab already drives the seat`], restart: false };
  const decision = acquireSeatDrive(seat, boot.me, deps, { force: flag === 'force' });
  if (decision.mode === 'passive') {
    return { lines: [decision.reason === 'lock-busy'
      ? `seat ${seat}: the lease is busy — try again`
      : decision.reason === 'old-build-holder'
      ? `seat ${seat}: driven by pid ${decision.holder?.pid ?? '?'} on an older build (it cannot see a takeover) — close that tab first`
      : `seat ${seat}: still driven by ${decision.holder?.nonce ? `els pane ${decision.holder.nonce}` : 'another TUI'} (pid ${decision.holder?.pid ?? '?'}, alive) — close that tab first, or /seat takeover force`], restart: false };
  }
  return { lines: [`seat ${seat}: lease taken (${decision.took}) — restarting this tab as the driver`], restart: true };
}

/** The wrapper and direct eln converge here, before session creation or child warmup. */
export async function refuseDuplicateHand(boot: SeatDriveBoot, deps: SeatDriveDeps = {},
  list = async () => (await import('../els/federation-client.js')).federationPaneRows()) {
  const { seat, decision, me } = boot;
  if (!seat || !(await import('../seat/hand-model-enforce.js')).isHandSeat(seat)) return;
  if (boot.passive) {
    if (me.restarted) return; // lost lease: allow the old tab to drain
    const h = decision?.holder;
    return `Seat ${seat} is already held at ${h ? `${h.host} ${h.nonce ?? 'pid ' + h.pid}` : 'a busy lease'}`;
  }
  const held = heldHand(seat, await list(), true);
  if (held && decision?.mode === 'owner') releaseSeatDrive(seat, me, deps);
  return held;
}

export function passiveTimer(quit: () => void, schedule = setTimeout, cancel = clearTimeout) {
  const ms = passiveIdleMs();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => { if (timer) cancel(timer); timer = undefined; };
  const turn = (busy: boolean) => { stop(); if (!busy) timer = schedule(quit, ms); };
  turn(false);
  return { turn, stop, ms };
}
