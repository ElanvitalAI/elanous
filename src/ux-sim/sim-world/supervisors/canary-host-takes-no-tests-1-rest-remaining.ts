import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { holdCanaryProbe } from '../../../worker/canary-probe-hold.js';
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-HOST-TAKES-NO-TESTS-1-REST-REMAINING',
  title: 'A canary verdict releases gate desk placement',
  async run(ctx) {
    const root = join(ctx.universeRoot, `verdict-${ctx.seed}-${ctx.engine}`);
    let observedHost = '', duringCount = 0, verdictCount = 0;
    const ask = (host: string) => {
      const now = Date.now(), at = new Date(now).toISOString();
      const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
        passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn', 'gh', 'codex', 'eln_version', 'userns', 'bwrap', 'mission_launch', 'codex_mirror', 'brain_login', 'gh_auth'] };
      const hosts = [host, 'other-host'].map(name => ({ host: name, roles: ['hand' as const], paid: false, paidApproved: false,
        hq: false, source: 'ledger' as const, health: 'healthy' as const, priority: 0, tags: ['role:hand'], state: 'active' as const, registryHealth: 'ready' as const, note: null, ncpu: 32, load1: 0, loadAt: at,
        memAvailGb: 256, diskFreeMb: 65536, readiness, capability: healMeasurements(readiness, null) }));
      const evidence: { skipped?: Record<string, string> } = {};
      const order = gatePlacement(now, { event() {} }, root, { slots: null, facts: hosts })({ purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: hosts.map(f => ({ host: f.host })), evidence });
      return { order: order.sort(), skipped: evidence.skipped ?? {} };
    };
    await canaryScene(root, 'fixed', undefined, {
      during(_root, host) {
        observedHost = host; duringCount++;
        const result = ask(host);
        assert.deepEqual(result.order, ['other-host']);
        assert.equal(result.skipped[host], 'canary probe hold');
      },
      after(_root, id) {
        const db = canaryLedger(root);
        try {
          const stored = db.query<{ row: string }, [string]>('SELECT row FROM probes WHERE request=?').get(id);
          assert.ok(stored, 'real probe verdict was recorded');
          const result = JSON.parse(stored.row);
          assert.equal(result.reason, 'ok', 'the real probe must pass');
          assert.equal(result.host, observedHost);
        } finally { db.close(); }
        assert.deepEqual(ask(observedHost).order, [observedHost, 'other-host'].sort());
        verdictCount++;
      },
    });
    assert.equal(duringCount, 1);
    assert.equal(verdictCount, 1);
    const release = holdCanaryProbe(root, observedHost, Date.now() - 1);
    try { assert.deepEqual(ask(observedHost).order, [observedHost, 'other-host'].sort()); }
    finally { release(); }
    ctx.recorder.event('verdict-releases-canary-host', { duringCount, verdictCount });
    return { ok: true };
  },
}];