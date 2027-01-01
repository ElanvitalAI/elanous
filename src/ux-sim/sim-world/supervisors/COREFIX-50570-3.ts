import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import { liveFleetSlots } from '../../../kit/stage-slots/live.js';
import { bodyCost } from '../../../resource-ledger/body-cost.js';
import { bodyCostRecorder } from '../../../resource-ledger/body-cost-recorder.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50570-3',
  title: 'Measured bodyCost changes fleet room admission while preserving per-host fallback',
  async run({ universeRoot, recorder }) {
    mkdirSync(universeRoot, { recursive: true });
    const root = mkdtempSync(join(universeRoot, 'cf3-'));
    try {
      const now = Date.parse('2026-12-23T05:00:00Z');
      const gate = liveReadinessGate(now);
      const readiness = { verdict: 'ready' as const, at: new Date(now).toISOString(), failed: [],
        passed: ['repo_fresh', 'disk', ...gate.contract!.checks.keys()], repoLagH: 0 };
      const facts: HostFact[] = [{
        host: 'h1', roles: ['hand'], health: 'healthy', paid: false, paidApproved: false,
        hq: false, priority: 1, note: null, source: 'ledger',
        ncpu: 16, load1: 0, memAvailGb: 50, diskFreeMb: 100_000,
        loadAt: new Date(now).toISOString(), readiness, capability: healMeasurements(readiness, {}),
      }];
      const before = liveFleetSlots({ now, stateRoot: root, facts }).cap;
      assert.ok(before >= 2, 'estimated fallback keeps per-host capacity');
      const path = resourceLedgerPath(root);
      for (let i = 0; i < 20; i++) {
        let t = now - 1000;
        const m = bodyCostRecorder({
          id: `cf3-${i}`, kind: 'codex', verb: 'mission', platform: 'linux', brain: 'codex',
          hostClass: 'x64', coverage: 'cgroup',
        }, { path, now: () => t });
        m.observe({ gib: 16, cpuSeconds: 0, scratchGib: 0 });
        t = now;
        m.observe({ gib: 16, cpuSeconds: 4, scratchGib: 0 });
        m.end('completed');
      }
      assert.equal(bodyCost('codex', 'mission', 'linux', { path, now }).source, 'measured');
      const after = liveFleetSlots({ now, stateRoot: root, facts }).cap;
      assert.ok(after < before, `measured 20 GiB body cost must shrink fleet room (${before} -> ${after})`);
      recorder.event('corefix.50570.3', { before, after });
      return { ok: true as const };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
