/** A host port for independent parts. This does not provision or reset PCs.
 * Only explicitly read-only work may be repeated: a timeout does not prove that
 * a guest stopped running, even if it was sent an abort signal.
 */
export interface Part<T> { id: string; input: T; readOnly: boolean }
export interface PartMove { part: string; from: string; to: string; reason: string }
export interface PartHandoff { part: string; pc: string | null; reason: string; lastStep: string | null }
export interface PartQueueReceipt<R> {
  results: { part: string; pc: string; result: R }[];
  moves: PartMove[];
  handoffs: PartHandoff[];
}
export interface PartQueueHost<T, R> {
  /** An operating value supplied by the host, not a queue default. */
  leaseMs: number;
  wake(pc: string, signal: AbortSignal): Promise<boolean>;
  run(pc: string, part: Part<T>, context: { signal: AbortSignal; step(name: string): void }): Promise<R>;
}

type State<T> = { part: Part<T>; tried: Set<string>; failures: number; lastPc: string | null; reason: string; lastStep: string | null };
type Attempt<T, R> = { state: State<T>; pc: string; ok: true; result: R } | { state: State<T>; pc: string; ok: false; reason: string };

/** Run a bounded, in-memory queue. A failed PC is retired for this run. Late
 * completions cannot alter the receipt. The host must also fence any effects
 * outside this queue; this port cannot cancel an uncooperative guest.
 */
export async function runPartQueue<T, R>(parts: readonly Part<T>[], pcs: readonly string[], host: PartQueueHost<T, R>): Promise<PartQueueReceipt<R>> {
  if (!Number.isSafeInteger(host.leaseMs) || host.leaseMs < 1 || host.leaseMs > 2_147_483_647) throw Error('A valid lease duration is required');
  if (new Set(parts.map(p => p.id)).size !== parts.length || parts.some(p => !p.id || typeof p.readOnly !== 'boolean')) throw Error('Invalid parts');
  if (new Set(pcs).size !== pcs.length || pcs.some(pc => !pc)) throw Error('Invalid PCs');
  const waiting: State<T>[] = parts.map(part => ({ part: { ...part }, tried: new Set(), failures: 0, lastPc: null, reason: '', lastStep: null }));
  const idle = [...pcs];
  const active = new Map<string, Promise<Attempt<T, R>>>();
  const receipt: PartQueueReceipt<R> = { results: [], moves: [], handoffs: [] };

  async function attempt(state: State<T>, pc: string): Promise<Attempt<T, R>> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    // Bound each wake and run by the lease so an unresponsive PC cannot stall the queue.
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(Error('PC did not answer before the lease expired')); }, host.leaseMs); });
    try {
      const work = async () => {
        if (!await host.wake(pc, controller.signal)) throw Error('PC did not wake');
        controller.signal.throwIfAborted();
        return host.run(pc, state.part, { signal: controller.signal, step(name) { if (live && !controller.signal.aborted) state.lastStep = name; } });
      };
      return { state, pc, ok: true, result: await Promise.race([work(), timeout]) };
    } catch (error) {
      return { state, pc, ok: false, reason: error instanceof Error ? error.message : 'PC broke' };
    } finally {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    }
  }
  while (waiting.length || active.size) {
    // Preserve FIFO among parts that the available PC is eligible to take.
    for (let i = 0; i < idle.length;) {
      const pc = idle[i]!;
      const index = waiting.findIndex(s => !s.tried.has(pc));
      if (index < 0) { i++; continue; }
      idle.splice(i, 1);
      const state = waiting.splice(index, 1)[0]!;
      if (state.lastPc !== null) receipt.moves.push({ part: state.part.id, from: state.lastPc, to: pc, reason: state.reason });
      state.tried.add(pc);
      active.set(pc, attempt(state, pc));
    }
    if (!active.size) {
      for (const state of waiting.splice(0)) receipt.handoffs.push({ part: state.part.id, pc: state.lastPc, reason: state.reason || 'No eligible PC available', lastStep: state.lastStep });
      break;
    }
    const outcome = await Promise.race(active.values());
    active.delete(outcome.pc);
    if (outcome.ok === true) {
      receipt.results.push({ part: outcome.state.part.id, pc: outcome.pc, result: outcome.result });
      idle.push(outcome.pc);
    } else {
      const state = outcome.state;
      state.failures++;
      state.lastPc = outcome.pc;
      state.reason = outcome.reason;
      // Conservatively do not retry even a failed wake for a non-read-only part.
      if (state.part.readOnly && state.failures <= 2) waiting.push(state);
      else receipt.handoffs.push({ part: state.part.id, pc: outcome.pc, reason: outcome.reason, lastStep: state.lastStep });
    }
  }
  return receipt;
}
