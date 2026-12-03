/** SEAT-PROVIDER-EXTERNAL-CONTROL — local provider/model control reaches the owning TUI and applies at its next turn boundary. */
export interface SeatModelRequest {
  readonly requestId: string;
  readonly provider: string;
  readonly model?: string;
}

export type SeatModelResult = 'applied-next-turn' | 'deferred-until-turn-boundary' | 'missing-session' | 'no-tui' | 'failed';
export type SeatModelTurnEndOutcome = 'applied-next-turn' | 'missing-session' | 'failed' | 'none';
type Handler = (request: SeatModelRequest) => Promise<SeatModelResult>;

let handler: Handler | null = null;

export function setSeatModelHandler(next: Handler): () => void {
  handler = next;
  return () => { if (handler === next) handler = null; };
}

export async function requestSeatModel(request: SeatModelRequest): Promise<SeatModelResult> {
  const current = handler;
  if (!current) return 'no-tui';
  try { return await current(request); } catch { return 'failed'; }
}

/**
 * Turn-boundary driver for live external model switches (TC #261636/#261920):
 * while a turn is running (`busy() === true`), the choice is held and never mutates the in-flight turn;
 * once the turn finishes (`turnEnded()`), the latest pending choice is applied for the next turn without restart.
 */
export function createSeatModelDriver(deps: {
  readonly busy: () => boolean;
  readonly apply: (request: SeatModelRequest, appliesAt: 'next-turn' | 'turn-boundary') => Promise<'applied-next-turn' | 'missing-session' | 'failed'>;
  readonly onQueued?: (request: SeatModelRequest) => void;
}) {
  let pending: SeatModelRequest | null = null;
  return {
    async request(request: SeatModelRequest): Promise<SeatModelResult> {
      if (deps.busy()) {
        pending = request;
        try { deps.onQueued?.(request); } catch { /* notification is best effort */ }
        return 'deferred-until-turn-boundary';
      }
      pending = null;
      return deps.apply(request, 'next-turn');
    },
    async turnEnded(): Promise<SeatModelTurnEndOutcome> {
      if (!pending || deps.busy()) return 'none';
      const next = pending;
      pending = null;
      return deps.apply(next, 'turn-boundary');
    },
  };
}
