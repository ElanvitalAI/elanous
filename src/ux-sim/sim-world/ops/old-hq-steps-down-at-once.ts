// The old host observes the move through the real fence, then loses the arbiter.
import { join } from 'node:path';
import { hqFenceDecision } from '../../../hq/hq.js';
import { serializeLease, type LeaseStore, type SshRunner } from '../../../hq/lease.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OLD-HQ-STEPS-DOWN-AT-ONCE',
  title: 'Old HQ steps down after seeing a newer generation',
  async run(ctx) {
    let now = 1000;
    let down = false;
    let standbyUp = true;
    let raw = serializeLease({ holder: 'old', generation: 1, acquiredAt: 1000, renewedAt: 1000, ttlSeconds: 1500 });
    const store: LeaseStore = {
      read: () => { if (down) throw new Error('arbiter unreachable'); return { now, raw }; },
      cas: () => { throw new Error('unexpected write'); },
    };
    const ssh: SshRunner = () => standbyUp
      ? { status: 0, stdout: '', stderr: '' }
      : { status: 255, stdout: '', stderr: 'timeout' };
    const deps = { config: { hostName: 'old', arbiter: 'arbiter', standby: 'standby', ttlSeconds: 1500, failOpenRoles: ['cron' as const] },
      store, ssh, localPath: join(ctx.universeRoot, 'old', 'hq', 'local.json'),
      seenPath: join(ctx.universeRoot, 'old', 'seen'), hostPath: join(ctx.universeRoot, 'old', 'host'), now: () => now, log: (() => {}) as never };
    const initial = hqFenceDecision('cron', deps);
    // A second host has not seen the move; its own isolated state tests the TTL boundary.
    const other = { ...deps, localPath: join(ctx.universeRoot, 'other', 'hq', 'local.json'), seenPath: join(ctx.universeRoot, 'other', 'seen') };
    const otherInitial = hqFenceDecision('git-push', other);
    raw = serializeLease({ holder: 'standby', generation: 2, acquiredAt: 1001, renewedAt: 1001, ttlSeconds: 1500 });
    now = 1001;
    const moved = hqFenceDecision('cron', deps);
    down = true;
    const reachable = hqFenceDecision('cron', deps);
    standbyUp = false;
    const ttlFallback = hqFenceDecision('cron', deps);
    now = 2500;
    const boundary = hqFenceDecision('git-push', other);
    now = 2501;
    const expired = hqFenceDecision('git-push', other);
    const failOpen = hqFenceDecision('cron', deps);
    ctx.recorder.event('hq.move-fence', { initial, otherInitial, moved, reachable, ttlFallback, boundary, expired, failOpen });
    if (!initial.run || !otherInitial.run || moved.run || moved.generation !== 2) return { ok: false, diff: 'setup did not observe the HQ move' };
    if (reachable.run || reachable.reason !== 'stale-generation' || reachable.generation !== 2) return { ok: false, diff: `C1 reachable standby: ${JSON.stringify(reachable)}` };
    if (ttlFallback.run || ttlFallback.reason !== 'stale-generation') return { ok: false, diff: `within-ttl fallback: ${JSON.stringify(ttlFallback)}` };
    if (!boundary.run || boundary.reason !== 'within-ttl' || expired.run || expired.reason !== 'no-quorum-expired') return { ok: false, diff: `E1 ttl boundary: ${JSON.stringify({ boundary, expired })}` };
    if (failOpen.run || failOpen.reason !== 'stale-generation') return { ok: false, diff: `E2 fail-open: ${JSON.stringify(failOpen)}` };
    return { ok: true };
  },
}];
