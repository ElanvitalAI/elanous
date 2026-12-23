import { nextState, type OneLineState } from './one-line-flow';

export interface OneLineClient {
  start(say: string): Promise<{ runId: string }>;
  state(runId: string): Promise<{ kind: string } & Record<string, unknown>>;
}

const unavailable = 'Making two versions is not ready on this computer yet';
const timeout = Symbol('timeout');
const cancelled = Symbol('cancelled');

/** Poll until a complete result, bounded even if a request never settles. */
export async function runOneLine(
  say: string, client: OneLineClient, show: (state: OneLineState) => void,
  opts: { signal: AbortSignal; pollMs: number; giveUpMs: number; resume?: string },
): Promise<OneLineState> {
  let current: OneLineState = { at: 'idle' };
  const emit = (event: { kind: string } & Record<string, unknown>) => {
    current = nextState(current, event);
    show(current);
    return current;
  };
  const deadline = Date.now() + Math.max(0, opts.giveUpMs);
  const bounded = <T,>(promise: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
    if (opts.signal.aborted) { reject(cancelled); return; }
    // A request that never answers must not leave an endless progress line: the deadline of the whole run ends it.
    const timer = setTimeout(() => finish(() => reject(timeout)), Math.max(0, deadline - Date.now()));
    const abort = () => finish(() => reject(cancelled));
    const finish = (fn: () => void) => { clearTimeout(timer); opts.signal.removeEventListener('abort', abort); fn(); };
    opts.signal.addEventListener('abort', abort, { once: true });
    promise.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
  });
  try {
    if (opts.signal.aborted) return current;
    emit({ kind: 'start' });
    const runId = opts.resume ?? (await bounded(Promise.resolve().then(() => client.start(say)))).runId;
    if (typeof runId !== 'string' || !runId.trim()) throw new Error('Incomplete response');
    while (true) {
      const event = await bounded(Promise.resolve().then(() => client.state(runId)));
      if (!event || typeof event.kind !== 'string') throw new Error('Incomplete response');
      if (/unknown[\s_-]+action/i.test(event.kind) || (event.kind === 'failure' && /unknown[\s_-]+action/i.test(String(event.what ?? event.reason ?? '')))) throw new Error('unknown action');
      if (!['progress', 'compare', 'link', 'failure'].includes(event.kind)) throw new Error('Unknown response');
      if (event.kind === 'compare' && event.runId !== runId) throw new Error('Incomplete response');
      const result = emit(event);
      if (result.at !== 'working') return result;
      // One look per pollMs: the server has no push for a design run.
      await bounded(new Promise<void>(resolve => setTimeout(resolve, Math.max(0, opts.pollMs))));
    }
  } catch (error) {
    if (error === cancelled || opts.signal.aborted) return current;
    const message = error instanceof Error ? error.message : '';
    return emit({ kind: 'failure',
      what: /unknown action/i.test(message) ? unavailable : error === timeout ? 'Making two versions took too long.' : 'Making two versions could not finish.',
      next: /unknown action/i.test(message) ? 'Try again after updating the app.' : 'Try again or check the run.',
    });
  }
}
