import type { readHqLease } from '../../../hq/hq.js';
import { directLand } from '../../../cli/land-direct-cli.js';
import type { SimWorldScenario } from '../types.js';

type Lease = ReturnType<typeof readHqLease>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-DIRECT-FOLLOWS-LEASE',
  title: 'Direct land routes to the HQ lease holder and preserves graph gates and launch deduplication',
  async run(ctx) {
    const head = ctx.seed.toString(16).padStart(40, '0');
    const input = { pr: String(45000 + ctx.seed), head, reason: 'synthetic direct landing' };
    const valid = { record: { holder: 'minih', generation: ctx.seed, renewedAt: 100 }, expired: false, ageSeconds: 1 } as Lease;
    const launched = new Set<string>();
    const attempts: { key: string; payload: Record<string, string> }[] = [];
    let host = 'mbp';
    let lease = valid;
    let gateRc = 0;
    const deps = {
      lease: () => lease,
      host: () => host,
      run: (payload: Record<string, string>, key: string) => {
        if (!launched.has(key)) {
          launched.add(key);
          attempts.push({ key, payload });
        }
        return gateRc;
      },
    };
    const nonHolder = directLand(input, deps);
    host = 'minih';
    const first = directLand(input, deps);
    const repeat = directLand(input, deps);
    lease = { ...valid, expired: true };
    const expired = directLand(input, deps);
    lease = valid;
    gateRc = 8;
    const failedGate = directLand({ ...input, head: 'f'.repeat(40) }, deps);
    const observed = { nonHolder, first, repeat, expired, failedGate, attempts };
    ctx.recorder.event('land.direct-lease', observed);
    if (nonHolder.ok || !nonHolder.message.includes('run this command on minih')
      || !first.ok || !repeat.ok || expired.ok || failedGate.ok
      || attempts.length !== 2 || attempts[0]?.key !== `land-direct:${input.pr}:${head}`
      || attempts[0]?.payload.pr !== input.pr || attempts[0]?.payload.head !== head
      || attempts[1]?.key !== `land-direct:${input.pr}:${'f'.repeat(40)}`)
      return { ok: false, reason: 'direct-lease-route-or-gate-mismatch', diff: JSON.stringify(observed) };
    return { ok: true };
  },
}];
