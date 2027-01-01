import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAuditPolicy } from '../../../kit/landing-audit/index.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import { missingRefWorld, skippedWorld } from './GOAL-LANDING-AUDIT-SKIP-NOT-REFUSAL-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T01:00:00Z');
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();

function mixedLaneBoundaryWorld(root: string) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  mkdirSync(join(root, 'stage-capacity'), { recursive: true });
  const policy = { ...loadAuditPolicy(), receivers: {} };
  const rows = [
    { event: 'decision', at: at(5), pr: 401, head: 'h401', action: 'hold', cls: 'hold', why: 'held: hold by OWNER-A' },
    { event: 'decision', at: at(4), pr: 402, head: 'h402', action: 'refuse', cls: 'review-must-fix', why: 'held: review fail' },
  ];
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'));
  writeFileSync(join(root, 'stage-capacity', 'latest.json'), JSON.stringify({
    at: at(0),
    stages: [{ id: 'land', label: 'Land', lever: 'measure', target: 2, queue: 5, queueNeed: 1, red: false, value: 10 }],
  }));
  const history = [
    `\x1et1\x1f${at(10)}\x1ffeat (#501)\x1fLand-Path: train\n`,
    `\x1et2\x1f${at(9)}\x1ffeat (#502)\x1fLand-Path: direct\n`,
    `\x1et3\x1f${at(8)}\x1ffeat (#503)\x1f\n`,
  ].join('');
  const result = runAudit({ stateRoot: root, nowMs: NOW, policy, run: () => ({ rc: 0, out: 'ok' }), output: { git: () => history } });
  assert(!('reason' in result));
  assert.deepEqual(result.skipped, { count: 1, byClass: { hold: 1 } });
  assert.equal(result.first?.class, 'review-hold');
  assert.equal(result.first?.count, 1);
  assert.deepEqual(result.landsPerHour, { total: 3, train: 1, hand: 1, unknown: 1 });
  // Unknown lane attribution leaves train throughput unmeasured (value: null) rather than guessing.
  assert.equal(result.pipeline?.stages[0]?.value, null);
  return { skipped: result.skipped, first: result.first, lands: result.landsPerHour };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-50134-PROOF',
  title: 'Verify landing skips vs refusals and main lane throughput boundaries for PR #50134',
  async run(ctx) {
    const skipDir = join(ctx.universeRoot, `skip-${ctx.seed}`);
    const missingDir = join(ctx.universeRoot, `missing-${ctx.seed}`);
    const mixedDir = join(ctx.universeRoot, `mixed-${ctx.seed}`);
    mkdirSync(skipDir, { recursive: true });
    mkdirSync(missingDir, { recursive: true });
    mkdirSync(mixedDir, { recursive: true });

    const skipped = skippedWorld(skipDir);
    assert.deepEqual(skipped.skipped, { count: 35, byClass: { draft: 32, hold: 1, claimed: 1, merged: 1 } });
    assert.equal(skipped.first?.class, 'stale-receipt');
    assert.equal(skipped.first?.count, 20);
    assert.deepEqual(skipped.lands, { total: 33, train: 0, hand: 33, unknown: 0 });

    const missing = missingRefWorld(missingDir);
    assert.equal(missing.lands, null);
    assert.deepEqual(missing.repairs, [{ pr: 1, rc: null }, { pr: 2, rc: 0 }]);

    const mixed = mixedLaneBoundaryWorld(mixedDir);
    ctx.recorder.event('supervisors.rebuild-pr-50134-proof', { seed: ctx.seed, skipped, missing, mixed });
    return { ok: true };
  },
}];
