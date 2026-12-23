// The thread side of residence-hands.ts: the shipped child-harness lifecycle, one driver per capsule, its body run by the residence's loop.
import { createChildHarnessFleetDriver, realChildHarnessHost, type CapsuleBodyInput, type ChildHarnessDriverOptions, type ChildHarnessHost } from './fleet-child-harness.js';
import { attachCapsuleDependencies } from './capsule-dependencies.js';
import type { ChildHarnessContinueResult } from './child-harness-continue.js';
import type { FleetDriver, FleetDriverPolicy } from './fleet.js';
import type { HandsCleaned, HandsReply, HandsRequest } from './residence-hands.js';

declare const self: { onmessage: ((event: MessageEvent<HandsRequest>) => void) | null };
const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function serveHands(options: Omit<ChildHarnessDriverOptions, 'runBody' | 'env'> = {}, host: ChildHarnessHost = realChildHarnessHost): void {
  const say = (message: HandsReply): void => postMessage(message);
  const drivers = new Map<string, FleetDriver>();
  const bodies = new Map<number, { readonly body: CapsuleBodyInput; resolve(end: ChildHarnessContinueResult): void; reject(error: Error): void }>();
  const answer = async (m: Exclude<HandsRequest, { t: 'body-end' }>): Promise<unknown> => {
    if (m.t === 'gap') return bodies.get(m.run)?.body.unfinished?.(m.reply) ?? null;
    if (m.t === 'call') {
      const driver = drivers.get(m.ref), call = driver?.[m.method] as ((...args: unknown[]) => Promise<unknown>) | undefined;
      if (!call) throw new Error(`no ${m.method} for capsule ${m.ref}`);
      const value = await call(m.ref, ...m.args);
      if (m.method !== 'cleanup') return value;
      const last = await driver!.collect(m.ref, m.args[0] as FleetDriverPolicy, 'done');
      drivers.delete(m.ref);
      return { report: value as HandsCleaned['report'], last } satisfies HandsCleaned;
    }
    const run = m.id;
    const driver = createChildHarnessFleetDriver(host, { ...options, ...(m.env ? { env: m.env } : {}), async runBody(body) {
      if (body.workdir.repo) attachCapsuleDependencies(body.workdir.repo, body.cwd);
      const ended = new Promise<ChildHarnessContinueResult>((resolve, reject) => bodies.set(run, { body, resolve, reject }));
      const abort = () => say({ t: 'abort', run });
      body.signal.addEventListener('abort', abort, { once: true });
      say({ t: 'body', run, body: { goal: body.goal, ...(body.goalId ? { goalId: body.goalId } : {}), workdir: body.workdir, cwd: body.cwd, continues: body.continues, most: body.most, repair: body.repair }, asks: body.unfinished !== undefined });
      if (body.signal.aborted) abort();
      try { return await ended; } finally { bodies.delete(run); body.signal.removeEventListener('abort', abort); }
    } });
    const spawned = await driver.spawn(m.input, m.policy, event => say({ t: 'emit', run, event }), m.fleetPolicy, pid => say({ t: 'pid', run, pid }));
    drivers.set(spawned.ref, driver);
    return spawned;
  };
  self.onmessage = ({ data: m }) => {
    if (m.t === 'body-end') { const body = bodies.get(m.run); return m.end ? body?.resolve(m.end) : body?.reject(new Error(m.error ?? 'body ended without a result')); }
    answer(m).then(value => say({ t: 'done', id: m.id, value }), (error: unknown) => say({ t: 'done', id: m.id, error: reason(error) }));
  };
}
serveHands(); // a simulation's thread imports this file and calls it again with its own options: the last call answers
