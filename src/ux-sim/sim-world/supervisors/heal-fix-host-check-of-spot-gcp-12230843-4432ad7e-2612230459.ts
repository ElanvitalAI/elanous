import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12230843-4432AD7E-2612230459',
  title: 'A spot identity mismatch does not hold host sanity',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'host-check-')), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-gcp-12230843-4432ad7e', 'spot-good'];
      const events = names.map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
        actor: { id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
          meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] } } }));
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, events.map(event => JSON.stringify(event)).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile'); mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      const retired: string[] = [];
      const run = () => sanityTick({ root, ledger, now, apply: true, budgetMs: 60_000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        retire: async host => { if (host === 'spot-gcp-12230843-4432ad7e') throw Error('Spot fleet identity mismatch'); retired.push(host); } });
      const first = await run();
      assert.deepEqual(first.errors, ['spot-gcp-12230843-4432ad7e: Error: Spot fleet identity mismatch'], `first errors: ${JSON.stringify(first.errors)}`);
      assert.deepEqual(retired, ['spot-good']);
      const second = await run();
      assert.equal(second.outcome, 'ok');
      assert.deepEqual(retired, ['spot-good']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-gcp-12230843-4432ad7e'], { why: 'Error: Spot fleet identity mismatch', runs: 2 });
      // A separate replay preserves the identity-mismatch evidence above while exercising
      // a provider operation that never answers, rather than an immediate rejection.
      const timeoutRoot = mkdtempSync(join(ctx.universeRoot, 'host-check-timeout-'));
      const timeoutLedger = resourceLedgerPath(timeoutRoot);
      mkdirSync(dirname(timeoutLedger), { recursive: true });
      writeFileSync(timeoutLedger, events.map(event => JSON.stringify(event)).join('\n') + '\n');
      const timeoutDir = join(timeoutRoot, 'host-registry/reconcile');
      mkdirSync(timeoutDir, { recursive: true });
      writeFileSync(join(timeoutDir, 'last.json'), readFileSync(join(dir, 'last.json')));
      const timeoutRetired: string[] = [], attempted: string[] = [];
      // source: #65232 — leave room for a slow source read and both retirement attempts.
      const tick = sanityTick({ root: timeoutRoot, ledger: timeoutLedger, now, apply: true, budgetMs: 1200,
        io: { stateRoot: timeoutRoot, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => {
          // source: #65232 — simulate a slow external source before exercising the stalled provider.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
          return { hosts: [], seats: {}, path: join(timeoutRoot, 'federation.yaml') };
        },
        retire: async host => {
          attempted.push(host);
          if (host === names[0]) return new Promise<void>(() => {});
          timeoutRetired.push(host);
        } });
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      // source: #65232 — wait long enough for the budgeted tick, but fail rather than hang indefinitely.
      const timed = await Promise.race([tick, new Promise<null>(resolve => { watchdog = setTimeout(() => resolve(null), 3000); })]);
      clearTimeout(watchdog);
      assert.notEqual(timed, null, 'expected sanityTick to finish after the host budget; observed it still pending after 3000ms');
      if (timed === null) throw new Error('sanityTick did not finish before the watchdog');
      assert.deepEqual(attempted, names, 'both hosts should be attempted despite the stalled retirement');
      assert.deepEqual(timed.errors, ['spot-gcp-12230843-4432ad7e: Error: retire(over budget)']);
      assert.deepEqual(timeoutRetired, ['spot-good']);
      const timeoutSaved = JSON.parse(readFileSync(join(timeoutRoot, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(timeoutSaved.failedItems['spot-gcp-12230843-4432ad7e'], { why: 'Error: retire(over budget)', runs: 1 });
      ctx.recorder.event('host-check.timeout', { errors: timed.errors, attempted, retired: timeoutRetired });
      ctx.recorder.event('host-check.replay', { errors: first.errors, retired, runs: 2 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
