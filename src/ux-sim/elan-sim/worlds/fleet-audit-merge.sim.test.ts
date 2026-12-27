import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../sim-world/kernel.js';
import { runPolicyChangeGate } from '../policy-change-gate.js';
import { REPO_ROOT } from '../policy.js';

test('merged audit packs exercise both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-merged-packs-'));
  try {
    for (const [worldId, only] of [['ops', 'AUD-FALSE-GREEN-WORLD-CROSSCHECK'], ['supervisors', 'AUD-PRIMARY-KPI-WORLD-CROSSCHECK']] as const) {
      const result = await runSimWorlds({ worldId, seed: 1, engine: 'both', only, stateRoot: root, runId: `merged-${worldId}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('a missing liaison map refuses situation-based audit readings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'audit-missing-map-'));
  try {
    for (const path of ['graphs/policies', 'graphs/loop-agents', 'graphs/triggers/supervisor-auditor-agent.yaml', 'src/ux-sim/elan-sim/scenes/fleet-audit']) {
      cpSync(join(REPO_ROOT, path), join(root, path), { recursive: true });
    }
    unlinkSync(join(root, 'graphs/policies/liaison-map.yaml'));
    const result = await runPolicyChangeGate(['graphs/policies/sup-audit-kpi.yaml'], root);
    expect(result.exitCode).toBe(1);
    expect(result.results[0]?.receipt?.ticks[0]?.judgement).toBe('train-manager=unknown · healthy=unknown');
    expect(result.results.map(r => [r.receipt?.scene, r.receipt?.verdict])).toEqual([
      ['AUD-FALSE-GREEN-CONTROL-KPI', 'fail'],
      ['SUP-AUDIT-FALSE-NORMAL-UNANSWERED-MAIL', 'pass'],
      ['SUP-AUDIT-FALSE-NORMAL', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
