// SIM-WORLD nexus · APP-LIFECYCLE-MUTATION-WRITERS:
// Boot create and the owner promote entrypoint reach the durable lifecycle ledger through the shared writers.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { backfillAppLifecycleCreated } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { promoteAppToLive } from '../../../nexus/apps/app-promote.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'APP-LIFECYCLE-MUTATION-WRITERS';
const { fixture } = parse(readFileSync(new URL(
  '../../worlds/packs/nexus/APP-LIFECYCLE-MUTATION-WRITERS.yaml', import.meta.url,
), 'utf8')) as { fixture: { app_prefix: string; fingerprint_hex: string; receipt_ttl_ms: number; clock_iso: string } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'App lifecycle entrypoints write the ledger through the shared mutation writers',
  async run(ctx) {
    const ledger = createAppLifecycleStore(join(ctx.universeRoot, `app-lifecycle-s${ctx.seed}.sqlite`));
    try {
      const booted = `${fixture.app_prefix}-boot-${ctx.seed}`;
      const late = `${fixture.app_prefix}-late-${ctx.seed}`;
      backfillAppLifecycleCreated(ledger, [booted]);
      backfillAppLifecycleCreated(ledger, [booted]);
      deepStrictEqual(ledger.events(booted).map(e => e.action), ['created']);

      const fingerprint = fixture.fingerprint_hex.repeat(64);
      const now = new Date(fixture.clock_iso);
      const runId = `run-${ctx.seed}`;
      const receipt = { id: `rcpt-${ctx.seed}`, appId: late, runId, createdAt: now.toISOString(), outcome: 'passed' as const, summary: 'ok', appFingerprint: fingerprint };
      const deps = {
        simulations: { snapshot: () => ({ status: 'passed' as const, runId, receipts: [receipt],
          events: [{ id: `ev-${ctx.seed}`, kind: 'app.sim.step' as const, appId: late, runId, ts: now.getTime(), data: { step: 'check', message: 'ok', receiptId: receipt.id } }] }) },
        lifecycle: ledger,
        currentFingerprint: () => fingerprint,
        withSourceLock: async <T>(_appId: string, run: (assertHeld: () => void) => T | Promise<T>): Promise<T> => await run(() => undefined),
        config: { appPromoteReceiptTtlMs: fixture.receipt_ttl_ms },
        now: () => now,
      };
      // Edge: a rejected promotion is pinned to main behaviour — no ledger write.
      deepStrictEqual(await promoteAppToLive({ appId: late, fingerprint, receiptId: 'missing' }, deps), { outcome: 'rejected', reason: 'receipt-missing' });
      deepStrictEqual(ledger.events(late), []);

      strictEqual((await promoteAppToLive({ appId: late, fingerprint, receiptId: receipt.id }, deps)).outcome, 'promoted');
      deepStrictEqual(ledger.events(late).map(e => `${e.action}:${e.outcome}`), ['created:succeeded', 'promoted:succeeded']);
      strictEqual(ledger.snapshot(late)?.status, 'live');
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally {
      ledger.close();
    }
  },
}];
