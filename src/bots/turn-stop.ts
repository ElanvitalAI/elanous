import { readBotsStopped } from './stop-config.js';

/** In-process cancellation and admission, optionally backed by a durable stop state. */
export class BotTurnStop {
  private stopped = false;
  private readonly active = new Set<AbortController>();

  constructor(private readonly persistedStopped: () => boolean = () => false) {}

  /** Add cancellation to an existing execution context without changing its own cancellation. */
  async run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const turn = this.begin();
    try {
      turn.signal.throwIfAborted();
      return await work(turn.signal);
    } finally {
      turn.finish();
    }
  }

  /** Register before the first asynchronous step; a stopped gate fails closed. */
  begin(): { signal: AbortSignal; finish: () => void } {
    if (this.stopped || this.persistedStopped()) throw new Error('All bots are stopped');
    const controller = new AbortController();
    this.active.add(controller);
    return {
      signal: controller.signal,
      finish: () => { this.active.delete(controller); },
    };
  }

  /** Aborts all registered work; starting again never revives old signals. */
  stop(): void {
    this.stopped = true;
    for (const controller of this.active) controller.abort();
    this.active.clear();
  }

  /** Only a human-facing control should call this. */
  start(): void { this.stopped = false; }
  isStopped(): boolean { return this.stopped || this.persistedStopped(); }
}

/** Every admission reads the durable shared state, including after service restart. */
export const botTurnStop = new BotTurnStop(readBotsStopped);
