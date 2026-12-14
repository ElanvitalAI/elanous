// DR-SEAT-WRITE-WRAPPER — after a lease transfer, a seat left on the former headquarters
// writes its ledger (mail · cell · decision) through the headquarters write path:
// the current holder's `.hq-bin/eln` wrapper and the headquarters nexus.
// A stale owner never opens its own ledger. «Send it to headquarters» is a route, not a refusal.
//
// S: the old host keeps the seat folder, and a local write there splits the ledger
//    (HQ-MOVE ㉖ — the fence covered only some CLI writes).
// C: refusing with «send it to headquarters» leaves every remote seat with no write
//    path when the office host is dead.
// A: the current holder applies the write on the headquarters ledger. Any other host
//    forwards through its `.hq-bin/eln` wrapper. No holder rejects the write.
import { join } from 'node:path';
import { hqFenceDecision, type HqDeps } from './hq.js';

export type SeatLedgerKind = 'mail' | 'cell' | 'decision';

/** One seat-ledger write. `body` is the mail text, the cell id, or the decision title. */
export interface SeatLedgerWrite {
  readonly kind: SeatLedgerKind;
  readonly seat: string;
  readonly body: string;
}

/** A row the headquarters ledger accepted. `host` is the holder that applied it. */
export interface SeatWriteApplied {
  readonly kind: SeatLedgerKind;
  readonly seat: string;
  readonly body: string;
  readonly at: string;
  readonly host: string;
}

/** The headquarters ledger. Only the nexus calls this, and only for the holder. */
export interface SeatLedger {
  /** The host whose files this ledger opens. The nexus checks it before `apply`. */
  readonly host: string;
  apply(write: SeatLedgerWrite, at: string): SeatWriteApplied;
}

export type SeatWriteResult =
  | {
      readonly ok: true;
      readonly routed: true;
      /** Rejections on this call. A routed write is always 0. */
      readonly rejected: 0;
      /** `<stateRoot>/.hq-bin/eln` — the path every remote seat confirms. */
      readonly wrapper: string;
      /** `local` on the holder; `wrapper` when another host forwarded. */
      readonly via: 'local' | 'wrapper';
      readonly host: string;
      readonly holder: string;
      readonly generation: number | null;
      readonly applied: SeatWriteApplied;
    }
  | {
      readonly ok: false;
      readonly routed: false;
      readonly rejected: 1;
      readonly wrapper: string;
      readonly via: 'rejected';
      readonly host: string;
      readonly holder: string | null;
      readonly generation: number | null;
      readonly reason: string;
    };

export interface SeatWriteInput {
  /** The host the seat is sitting on — the former headquarters, or the current one. */
  readonly host: string;
  readonly write: SeatLedgerWrite;
  /** State root of `host`. The wrapper file lives here; the ledger does not. */
  readonly stateRoot: string;
  readonly hq?: HqDeps;
  /** The current holder's ledger. Required to apply; absent on a non-holder rejects. */
  readonly ledger?: SeatLedger;
  readonly now?: () => string;
}

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/;

/** The seat wrapper a remote seat confirms: `<stateRoot>/.hq-bin/eln`. */
export function seatWriteWrapperPath(stateRoot: string): string {
  return join(stateRoot, '.hq-bin', 'eln');
}

function checkWrite(write: SeatLedgerWrite): void {
  if (write.kind !== 'mail' && write.kind !== 'cell' && write.kind !== 'decision') {
    throw new Error(`seat write: unknown ledger kind ${String(write.kind)}`);
  }
  if (!SEAT.test(write.seat)) throw new Error(`seat write: invalid seat ${JSON.stringify(write.seat)}`);
  if (!write.body.trim()) throw new Error('seat write: empty body');
}

/**
 * The headquarters nexus. It applies a write only when this process is the lease holder.
 * A stale owner that reaches the nexus directly is rejected before the ledger opens.
 */
export function headquartersNexus(input: {
  /** The host this nexus serves. A nexus is the headquarters only while it holds the lease. */
  readonly host: string;
  readonly hq?: HqDeps;
  readonly ledger: SeatLedger;
}): SeatLedger {
  return {
    host: input.host,
    apply(write, at) {
      const decision = hqFenceDecision('ledger-cli', input.hq ?? {});
      if (!decision.run || decision.holder !== input.host) {
        throw new Error(`headquarters nexus rejected ${write.kind} on ${input.host} (holder ${decision.holder ?? 'none'})`);
      }
      if (input.ledger.host !== input.host) {
        throw new Error(`headquarters nexus on ${input.host} refused ${input.ledger.host}'s ledger`);
      }
      const applied = input.ledger.apply(write, at);
      if (applied.host !== input.host) {
        throw new Error(`headquarters nexus on ${input.host} applied a row for ${applied.host}`);
      }
      return applied;
    },
  };
}

/** The lease as the holder would see it: same store, no host file, no stale local generation. */
function asHolder(deps: HqDeps, holder: string, stateRoot: string): HqDeps {
  return {
    ...deps,
    config: { ...(deps.config ?? {}), hostName: holder },
    hostPath: join(stateRoot, `.seat-write-host-${holder}`),
    localPath: join(stateRoot, `.seat-write-local-${holder}.json`),
  };
}

/**
 * One seat-ledger write through the headquarters path.
 * The holder applies it on the headquarters ledger (`via: 'local'`).
 * A former headquarters — not the holder, lease still live — forwards through
 * `.hq-bin/eln` (`via: 'wrapper'`) and does not touch a local ledger.
 * No live holder, a released lease, a stale generation, or a frozen ledger rejects it.
 */
export function writeSeatLedger(input: SeatWriteInput): SeatWriteResult {
  checkWrite(input.write);
  const wrapper = seatWriteWrapperPath(input.stateRoot);
  const deps = input.hq ?? {};
  const caller = hqFenceDecision('ledger-cli', deps);
  const named = caller.holder ?? null;
  const base = { wrapper, host: input.host, holder: named, generation: caller.generation ?? null };
  // The caller's own confirmation is behind the live lease (a returning old headquarters).
  if (caller.reason === 'stale-generation') {
    return {
      ...base, ok: false, routed: false, rejected: 1, via: 'rejected',
      reason: `seat write rejected: ${input.host} confirms a stale generation (holder ${named ?? 'none'} gen ${caller.generation ?? 'none'})`,
    };
  }
  if (caller.reason === 'write-freeze' || !named) {
    return {
      ...base, ok: false, routed: false, rejected: 1, via: 'rejected',
      reason: `seat write rejected: ${input.host} is not the headquarters (holder ${named ?? 'none'} gen ${caller.generation ?? 'none'}, ${caller.reason})`,
    };
  }
  const holderDeps = caller.run && named === input.host ? deps : asHolder(deps, named, input.stateRoot);
  const live = holderDeps === deps ? caller : hqFenceDecision('ledger-cli', holderDeps);
  if (!live.run || live.holder !== named) {
    return {
      ...base, ok: false, routed: false, rejected: 1, via: 'rejected',
      reason: `seat write rejected: ${named} is not a live headquarters (${live.reason})`,
    };
  }
  if (!input.ledger) {
    return {
      ...base, holder: named, ok: false, routed: false, rejected: 1, via: 'rejected',
      reason: `seat write rejected: ${input.host} has no .hq-bin route to ${named}`,
    };
  }
  const at = (input.now ?? (() => new Date().toISOString()))();
  const via = input.host === named ? 'local' : 'wrapper';
  // The wrapper's forward is applied by the holder's nexus, never by the caller's process.
  // A ledger that is not the holder's is a stale-owner write: rejected, nothing applied.
  try {
    const applied = headquartersNexus({ host: named, hq: holderDeps, ledger: input.ledger }).apply(input.write, at);
    return { ...base, holder: named, generation: live.generation ?? null, ok: true, routed: true, rejected: 0, via, applied };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (!reason.startsWith('headquarters nexus')) throw error;
    return { ...base, holder: named, generation: live.generation ?? null, ok: false, routed: false, rejected: 1, via: 'rejected', reason };
  }
}
