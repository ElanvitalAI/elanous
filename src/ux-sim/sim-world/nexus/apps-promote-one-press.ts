// Partial evidence: the existing promotion entry records the exact checked source revision.
import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { promoteAppToLive } from '../../../nexus/apps/app-promote.js';
import { withAppSourceLock } from '../../../nexus/apps/app-source-snapshot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PROMOTE-ONE-PRESS',
  title: 'Promotion records the checked source revision',
  async run(ctx) {
    const lifecycle = createAppLifecycleStore(join(ctx.universeRoot, `promotion-${ctx.seed}.sqlite`));
    try {
      const fingerprint = 'a'.repeat(64);
      const now = new Date('2026-12-02T02:00:00Z');
      const receipt = { id: 'receipt-4', appId: 'demo', runId: 'run-4', createdAt: now.toISOString(), outcome: 'passed' as const, summary: 'passed', appFingerprint: fingerprint };
      const deps = {
        lifecycle,
        simulations: { snapshot: () => ({ status: 'passed' as const, runId: 'run-4', receipts: [receipt], events: [{ id: 'event-4', kind: 'app.sim.step' as const, appId: 'demo', runId: 'run-4', ts: now.getTime(), data: { step: 'check', message: 'passed', receiptId: 'receipt-4' } }] }) },
        currentFingerprint: () => fingerprint,
        withSourceLock: <T>(appId: string, run: (assertHeld: () => void) => T | Promise<T>): Promise<T> => withAppSourceLock(appId, ctx.universeRoot, run),
        now: () => now,
      };
      const input = { appId: 'demo', fingerprint, receiptId: 'receipt-4' };
      const results = await Promise.all([promoteAppToLive(input, deps), promoteAppToLive(input, deps)]);
      strictEqual(results.filter(result => result.outcome === 'promoted').length, 2);
      strictEqual(lifecycle.events('demo').filter(event => event.action === 'promoted').length, 1, 'simultaneous requests must write one promotion');
      strictEqual((await promoteAppToLive(input, deps)).outcome, 'promoted');
      strictEqual(lifecycle.events('demo').filter(event => event.action === 'promoted').length, 1, 'retry must not write another promotion');
      strictEqual(lifecycle.snapshot('demo')?.currentVersion, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'expected the checked revision in the live projection');
      strictEqual((await promoteAppToLive({ appId: 'demo', fingerprint, receiptId: 'missing' }, deps)).outcome, 'rejected');
      const failedRun = { ...deps, simulations: { snapshot: () => ({ ...deps.simulations.snapshot(), status: 'failed' as const }) } };
      strictEqual((await promoteAppToLive(input, failedRun)).outcome, 'rejected', 'a passed receipt in a failed simulation cannot promote');
      strictEqual(lifecycle.snapshot('demo')?.currentVersion, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'expected rejection to preserve the projected revision');
      lifecycle.appendEvent(createAppLifecycleEvent({ appId: 'demo', action: 'paused', environment: 'live', actor: 'user' }));
      strictEqual((await promoteAppToLive(input, deps)).outcome, 'promoted');
      strictEqual(lifecycle.snapshot('demo')?.status, 'live', 'promotion of paused current revision must actually resume');
      lifecycle.appendEvent(createAppLifecycleEvent({ appId: 'demo', action: 'trashed', environment: 'live', actor: 'user' }));
      strictEqual((await promoteAppToLive(input, deps)).outcome, 'rejected', 'archived app cannot be reported promoted');
      strictEqual(lifecycle.snapshot('demo')?.status, 'trashed');
      lifecycle.appendEvent(createAppLifecycleEvent({ appId: 'demo', action: 'purged', environment: 'live', actor: 'user' }));
      strictEqual((await promoteAppToLive(input, deps)).outcome, 'rejected', 'purged app cannot be reported promoted');
      strictEqual(lifecycle.snapshot('demo')?.status, 'purged');
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally { lifecycle.close(); }
  },
}];
