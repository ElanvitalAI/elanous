// BODY-PICK — the single capability and room decision boundary for Union parts.
// Observation: each part's needs and the currently advertised bodies; judgment: capability,
// ladder order, memory and seats; recovery: wait for room or hand off from a saved checkpoint.

export type BodyKind = 'subagent' | 'child-harness' | 'mission' | 'hand-tab' | 'ta-pod';

export interface PartBodyNeeds {
  readonly tools?: readonly string[];
  readonly memoryMb: number;
  readonly seats: number;
}

export interface BodyOffer {
  readonly kind: BodyKind | string;
  /** Lower rank is lighter. This is the policy ladder, not a caller-selected body name. */
  readonly rank: number;
  readonly tools: readonly string[];
  readonly available: boolean;
  readonly memoryMb: number;
  readonly seats?: number;
}

export interface BodyRoom {
  readonly memoryMb: number;
  readonly seats: number;
}

export interface BodyPick {
  readonly status: 'picked' | 'wait' | 'stuck';
  readonly body: BodyOffer | null;
  readonly reason: string;
  /** The part may be queued without occupying a body when this is wait. */
  readonly needs: PartBodyNeeds;
}

const validNeed = (needs: PartBodyNeeds): boolean => Number.isFinite(needs.memoryMb) && needs.memoryMb >= 0
  && Number.isInteger(needs.seats) && needs.seats > 0;
const capable = (body: BodyOffer, needs: PartBodyNeeds): boolean =>
  Number.isFinite(body.memoryMb) && body.memoryMb >= needs.memoryMb
  && (body.seats ?? 1) >= needs.seats && (needs.tools ?? []).every(tool => body.tools.includes(tool));
const fits = (body: BodyOffer, needs: PartBodyNeeds, room: BodyRoom): boolean =>
  body.available && body.memoryMb <= room.memoryMb && (body.seats ?? 1) <= room.seats;

/**
 * Choose without allowing a caller to name a concrete body. A heavier choice is only
 * returned with a durable, human-readable reason. A capable body with no room returns
 * `wait`, so an unrelated part can proceed.
 */
export function pickLightestBody(offers: readonly BodyOffer[], needs: PartBodyNeeds, room: BodyRoom, promotionReason?: string): BodyPick {
  if (!validNeed(needs) || !Number.isFinite(room.memoryMb) || room.memoryMb < 0 || !Number.isInteger(room.seats) || room.seats < 0)
    throw new Error('Invalid body-pick needs or room');
  const capableBodies = [...offers].filter(body => capable(body, needs)).sort((a, b) => a.rank - b.rank);
  if (!capableBodies.length) return { status: 'stuck', body: null, needs, reason: 'no body advertises the required tools, memory and seats' };
  const available = capableBodies.filter(body => body.available);
  if (!available.length) return { status: 'stuck', body: null, needs, reason: 'no capable body is available; part is stuck' };
  const lightest = capableBodies[0]!;
  const chosen = available.find(body => fits(body, needs, room));
  if (!chosen) return { status: 'wait', body: null, needs, reason: `no room for capable body ${available[0]!.kind}; part waits for memory/seats` };
  if (chosen.rank > lightest.rank) {
    const reason = promotionReason?.trim() || `lighter body ${lightest.kind} has no room`;
    return { status: 'picked', body: chosen, needs, reason: `promoted to ${chosen.kind}: ${reason}` };
  }
  return { status: 'picked', body: chosen, needs, reason: `lightest-capable: ${chosen.kind}` };
}

/** A small FIFO room ledger. Reservations are made before a body starts and released in finally. */
export class BodyRoomLedger {
  private memoryMb: number;
  private seats: number;
  private readonly total: BodyRoom;
  private readonly waiters: (() => void)[] = [];
  constructor(room: BodyRoom) {
    if (!Number.isFinite(room.memoryMb) || room.memoryMb < 0 || !Number.isInteger(room.seats) || room.seats < 0) throw new Error('Invalid body room');
    this.memoryMb = room.memoryMb;
    this.seats = room.seats;
    this.total = { ...room };
  }
  get room(): BodyRoom { return { memoryMb: this.memoryMb, seats: this.seats }; }
  canReserve(needs: PartBodyNeeds): boolean { return needs.memoryMb <= this.memoryMb && needs.seats <= this.seats; }
  reserve(needs: PartBodyNeeds): boolean {
    if (!validNeed(needs) || !this.canReserve(needs)) return false;
    this.memoryMb -= needs.memoryMb; this.seats -= needs.seats; return true;
  }
  release(needs: PartBodyNeeds): void {
    this.memoryMb += needs.memoryMb; this.seats += needs.seats;
    const wake = this.waiters.splice(0);
    wake.forEach(fn => fn());
  }
  async waitForRoom(needs: PartBodyNeeds, signal?: AbortSignal): Promise<boolean> {
    if (!validNeed(needs)) throw new Error('Invalid body needs');
    if (needs.memoryMb > this.total.memoryMb || needs.seats > this.total.seats) return false;
    while (!this.canReserve(needs)) {
      if (signal?.aborted) return false;
      await new Promise<void>(resolve => {
        const wake = () => { signal?.removeEventListener('abort', wake); resolve(); };
        this.waiters.push(wake);
        signal?.addEventListener('abort', wake, { once: true });
      });
    }
    return this.reserve(needs);
  }
}
