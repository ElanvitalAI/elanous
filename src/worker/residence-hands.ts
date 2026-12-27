// RESIDENCE-NO-STALL. S: a capsule's folder work (worktree, dependencies, ship check, cleanup) is synchronous by design.
// Q: how do eight subagents share one event loop without waiting for each other's git? A: that half runs on a few shared threads; the
// model turns stay on the loop. Observe: fleet.residence hands-* events. Decide: the thread with the fewest open capsules takes the next one.
// Recover: a dead thread rejects its calls and aborts its bodies, so the batch reads them as lost and moves the goals from their checkpoints.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { withOpsValues } from '../kit/ops-values/reader.js';
import { debug } from '../debug/log.js';
import type { WorkerOwnEvent } from './contract.js';
import type { FleetDriver, FleetSpawnInput } from './fleet.js';
import { workerFleetPolicyPath, type FleetDriverPolicy, type WorkerFleetPolicy } from './fleet-policy.js';
import type { CapsuleBodyInput, ChildHarnessDriverOptions } from './fleet-child-harness.js';
import type { ChildHarnessContinueResult } from './child-harness-continue.js';

export type RunCapsuleBody = NonNullable<ChildHarnessDriverOptions['runBody']>;
type Env = Readonly<Record<string, string | undefined>>;
export type HandsRequest =
  | { t: 'spawn'; id: number; input: FleetSpawnInput; policy: FleetDriverPolicy; fleetPolicy?: WorkerFleetPolicy; env?: Env }
  | { t: 'call'; id: number; ref: string; method: 'collect' | 'cleanup' | 'stop' | 'steer'; args: unknown[] }
  | { t: 'gap'; id: number; run: number; reply: string }
  | { t: 'body-end'; run: number; end?: ChildHarnessContinueResult; error?: string };
/** A batch looks every 2 s and a clean folder is gone sooner, so the last answer leaves with the capsule. */
export interface HandsCleaned { readonly report: Awaited<ReturnType<NonNullable<FleetDriver['cleanup']>>>; readonly last: Awaited<ReturnType<FleetDriver['collect']>> }
export type HandsReply =
  | { t: 'done'; id: number; value?: unknown; error?: string }
  | { t: 'emit'; run: number; event: WorkerOwnEvent } | { t: 'pid'; run: number; pid: number } | { t: 'abort'; run: number }
  | { t: 'body'; run: number; body: Pick<CapsuleBodyInput, 'goal' | 'goalId' | 'workdir' | 'cwd' | 'continues' | 'most' | 'repair'>; asks: boolean };

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));
interface Run { readonly emit: (event: WorkerOwnEvent) => void; readonly onPid?: (pid: number) => void; readonly inContext: <T>(call: () => T) => T; readonly abort: AbortController; readonly at: number }

class Hand {
  readonly refs = new Map<string, number>(); opening = 0; dead: string | null = null;
  private readonly worker: Worker;
  private readonly calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readonly runs = new Map<number, Run>();
  private next = 0;
  constructor(entry: string | URL, private readonly runBody: RunCapsuleBody) {
    this.worker = new Worker(entry, { env: { ...process.env } as Record<string, string> });
    this.worker.onmessage = event => { void this.receive(event.data as HandsReply); };
    this.worker.onerror = event => this.end(event.message || 'thread error');
    this.worker.addEventListener('close', () => this.end('thread closed'));
    (this.worker as { unref?(): void }).unref?.();
  }
  get load(): number { return this.refs.size + this.opening; }
  private end(why: string): void {
    if (this.dead) return;
    this.dead = why;
    debug.log('fleet.residence', 'hands-lost', { why: why.slice(0, 200), capsules: this.refs.size }, { level: 'warn' });
    for (const call of this.calls.values()) call.reject(new Error(`residence hands lost: ${why}`));
    for (const run of this.runs.values()) run.abort.abort();
    this.calls.clear(); this.runs.clear();
  }
  private ask(message: HandsRequest & { id: number }): Promise<unknown> {
    if (this.dead) return Promise.reject(new Error(`residence hands lost: ${this.dead}`));
    return new Promise((resolve, reject) => { this.calls.set(message.id, { resolve, reject }); this.worker.postMessage(message); });
  }
  async spawn(input: FleetSpawnInput, policy: FleetDriverPolicy, run: Pick<Run, 'emit' | 'onPid'>, fleetPolicy?: WorkerFleetPolicy, env?: Env) {
    const id = ++this.next;
    // The goal's account lives in the caller's async context; the body starts from a thread message, which has none.
    this.runs.set(id, { ...run, inContext: AsyncLocalStorage.snapshot(), abort: new AbortController(), at: Date.now() });
    this.opening++;
    try { const spawned = await this.ask({ t: 'spawn', id, input, policy, fleetPolicy, env }) as Awaited<ReturnType<FleetDriver['spawn']>>; this.refs.set(spawned.ref, id); return spawned; }
    catch (error) { this.runs.delete(id); throw error; }
    finally { this.opening--; }
  }
  /** The capsule is gone: a residence lives for days, so nothing of it stays. */
  forget(ref: string): void { this.runs.delete(this.refs.get(ref)!); this.refs.delete(ref); }
  call(ref: string, method: 'collect' | 'cleanup' | 'stop' | 'steer', args: unknown[]): Promise<unknown> { return this.ask({ t: 'call', id: ++this.next, ref, method, args }); }
  private async receive(m: HandsReply): Promise<void> {
    if (m.t === 'done') { const call = this.calls.get(m.id); this.calls.delete(m.id); return m.error === undefined ? call?.resolve(m.value) : call?.reject(new Error(m.error)); }
    const run = this.runs.get(m.run);
    if (!run) return;
    if (m.t === 'emit') return run.emit(m.event);
    if (m.t === 'pid') return run.onPid?.(m.pid);
    if (m.t === 'abort') return run.abort.abort();
    if (!m.body.repair) debug.log('fleet.residence', 'body-started', { capsule: m.body.workdir.body?.id, prepareMs: Date.now() - run.at });
    const unfinished = m.asks ? (reply: string) => this.ask({ t: 'gap', id: ++this.next, run: m.run, reply }) as Promise<string | null> : undefined;
    const end = await run.inContext(() => this.runBody({ ...m.body, signal: run.abort.signal, unfinished })).then(value => ({ end: value }), (error: unknown) => ({ error: reason(error) }));
    if (!this.dead) this.worker.postMessage({ t: 'body-end', run: m.run, ...end } satisfies HandsRequest);
  }
}

/** How many threads share the folder work of one process (worker-fleet.yaml residence.hands). */
export function loadResidenceHands(path = workerFleetPolicyPath()): number {
  const n = (withOpsValues('worker-fleet.yaml', parse(readFileSync(path, 'utf8'))) as { residence?: { hands?: unknown } }).residence?.hands;
  if (!Number.isSafeInteger(n) || (n as number) < 1) throw new Error('worker-fleet.yaml residence.hands: a whole number of threads ≥ 1 is required');
  return n as number;
}

/** The capsule half of the subagent driver on at most `size` threads. A thread starts when every open one is busy. */
export function createResidenceHands(size: number, entry: string | URL = new URL('./residence-hands-thread.ts', import.meta.url)) {
  const hands: Hand[] = [], owner = new Map<string, Hand>(), ended = new Map<string, HandsCleaned['last']>();
  const cleaning = new Map<string, Promise<HandsCleaned>>();
  return (runBody: RunCapsuleBody, env?: Env): FleetDriver => {
    const on = (ref: string): Hand => { const hand = owner.get(ref); if (!hand) throw new Error(`residence hands: unknown capsule ${ref}`); return hand; };
    return {
      id: 'child-harness',
      async spawn(input, policy, emit, fleetPolicy, onPid) {
        for (let i = hands.length - 1; i >= 0; i--) if (hands[i]!.dead) hands.splice(i, 1);
        let hand = hands.slice().sort((a, b) => a.load - b.load)[0];
        if (!hand || (hand.load > 0 && hands.length < size)) hands.push(hand = new Hand(entry, runBody));
        const spawned = await hand.spawn(input, policy, { emit, onPid }, fleetPolicy, env);
        owner.set(spawned.ref, hand);
        return spawned;
      },
      async collect(ref, policy, state) {
        const pending = cleaning.get(ref);
        if (pending) return (await pending).last;
        try {
          return ended.get(ref) ?? await on(ref).call(ref, 'collect', [policy, state]) as Awaited<ReturnType<FleetDriver['collect']>>;
        } catch (error) {
          // A collect already in flight can reach the thread after cleanup removed the capsule.
          await cleaning.get(ref);
          const last = ended.get(ref);
          if (last) return last;
          throw error;
        }
      },
      async cleanup(ref, policy) {
        const hand = on(ref);
        let pending = cleaning.get(ref);
        if (!pending) {
          pending = (async () => {
            const result = await hand.call(ref, 'cleanup', [policy]) as HandsCleaned;
            ended.set(ref, result.last); hand.forget(ref); owner.delete(ref);
            return result;
          })();
          cleaning.set(ref, pending);
        }
        try { return (await pending).report; } finally { if (cleaning.get(ref) === pending) cleaning.delete(ref); }
      },
      stop: async (ref, why) => await on(ref).call(ref, 'stop', [why]) as string,
      steer: async (ref, text) => await on(ref).call(ref, 'steer', [text]) as string,
    };
  };
}
