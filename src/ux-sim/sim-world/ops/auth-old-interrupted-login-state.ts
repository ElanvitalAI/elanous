import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pendingExpiry, restoreAuth } from '../../../kit/host-readiness/auth-restore.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import type { HostSweepResult } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTH-OLD-INTERRUPTED-LOGIN-STATE', title: 'Legacy interrupted login expires and retries',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'host-readiness', 'auth');
    const host: HostFact = { host: 'synthetic-auth', source: 'ledger', state: 'active', roles: [], tags: ['body:grok=needs-login'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 1, note: null };
    const file = join(dir, createHash('sha256').update(JSON.stringify([host.host, 'grok'])).digest('hex') + '.json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify({ day: '2026-12-22', attempts: 0, pending: true, blocked: 'interrupted-login' }));
    const start = Date.parse('2026-12-22T01:00:00Z');
    let starts = 0, green = false;
    const row = (): HostSweepResult => ({ host: host.host, kind: 'permanent', outcome: 'ready', failed: [], checks: [], why: '', passed: green ? ['brain_login:grok'] : [], measuredAt: new Date(start).toISOString() });
    const sweep = (at: number) => restoreAuth(root, host, loadReadinessPolicy(), row(), async () => row(), () => new Date(start + at), async () => { starts++; green = true; return { result: 'signed-in' }; });
    const first = await sweep(0), waiting = await sweep(pendingExpiry() - 1), after = await sweep(pendingExpiry());
    const actions = [first.actions, waiting.actions, after.actions];
    ctx.recorder.event('legacy-login', { starts, actions });
    return starts === 1 && JSON.stringify(actions) === JSON.stringify([['brain_login:grok:relogin:pending'], ['brain_login:grok:relogin:pending'], ['brain_login:grok:relogin:signed-in', 'brain_login:grok:restored']]) ? { ok: true } : simWorldFailure(`legacy login: ${starts} ${JSON.stringify(actions)}`);
  },
}];
