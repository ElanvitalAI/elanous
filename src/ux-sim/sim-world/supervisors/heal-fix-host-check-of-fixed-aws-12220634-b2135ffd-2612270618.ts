import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seedGateMirror } from '../../../guardian/heal-gate-mirror.js';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BAD = 'fixed-aws-12220634-b2135ffd';
const GOOD = 'gate-other';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-FIXED-AWS-12220634-B2135FFD-2612270618',
  title: 'A failed gate mirror check leaves other hosts moving',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'host-check'), repo = join(root, 'not-a-repository');
      mkdirSync(repo, { recursive: true });
      const ledger = resourceLedgerPath(root), now = new Date(), completed: string[] = [];
      recordWorldEvents([BAD, GOOD].map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
        actor: { id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
          meta: { registryState: 'active', registryHealth: 'ready', roles: ['gate'], tags: ['role:gate', 'billing:owned'],
            readiness: { at: now.toISOString(), verdict: 'ready', failed: [], passed: ['base', 'gate_role', 'gate_runtime', 'pty_spawn', 'data_disk'] } } } })), ledger);
      let hang = false;
      const tick = () => sanityTick({ root, ledger, now, apply: true, budgetMs: 9000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [BAD, GOOD], seats: {}, path: join(root, 'federation.yaml') }),
        repair: { busy: () => false, mirror: async (host, options) => {
          if (host === BAD) {
            if (hang) return new Promise<string>(() => {});
            return seedGateMirror(host, { repo, mirror: '~/mirror/test.git', timeoutMs: options?.timeoutMs });
          }
          completed.push(host); return 'mirror-seeded; awaiting readiness sweep';
        } } });
      const first = await tick();
      assert.equal(first.errors.length, 1);
      assert.match(first.errors[0]!, /^fixed-aws-12220634-b2135ffd: Error: Command failed: git/);
      assert.match(first.errors[0]!, /fatal: Need a repository to create a bundle/);
      assert.deepEqual(completed, ['gate-other']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.match(saved.failedItems[BAD].why, /fatal: Need a repository to create a bundle/);
      const rows = readFileSync(join(root, 'host-registry/heal.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const failure = rows.find(row => row.host === BAD && row.kind === 'readiness-gap');
      assert.equal(failure.action, 'failed');
      assert.match(failure.error, /fatal: Need a repository to create a bundle/);
      assert.equal(rows.find(row => row.host === GOOD && row.kind === 'readiness-gap').action, 'mirror-seeded; awaiting readiness sweep');
      hang = true;
      const start = performance.now(), timed = await tick();
      assert.ok(performance.now() - start < 12000, 'silent check must end automatically');
      assert.deepEqual(timed.errors, ['fixed-aws-12220634-b2135ffd: Error: readiness-gap(over budget)']);
      assert.deepEqual(completed, ['gate-other', 'gate-other']);
      const after = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(after.failedItems[BAD], { why: 'Error: readiness-gap(over budget)', runs: 2 });
      ctx.recorder.event('host-check.replay', { failure: first.errors, timeout: timed.errors, completed });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
