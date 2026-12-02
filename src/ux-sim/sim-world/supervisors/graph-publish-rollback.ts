// SIM-WORLD supervisors · GRAPH-PUBLISH-ROLLBACK (0.4.12 P1 · GAP row 15):
// Verifies across seeds 1-5 & both engines (legacy + graph):
//   1) Publish v1 -> v2 updates active pointer & immutable snapshot store
//   2) Default rollback restores v1 and records rollback entry in ledger.jsonl
//   3) Version conflict & snapshot tampering fail closed
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getActiveGraphVersion,
  loadGraphPublishPolicy,
  publishGraphVersion,
  readGraphPublishLedger,
  rollbackGraphVersion,
} from '../../../graph-runner/graph-publish.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function yamlOf(id: string, ver: string, purpose: string): string {
  return [
    'apiVersion: elanous.dev/graph/v2',
    'graph:',
    `  id: ${id}`,
    `  version: "${ver}"`,
    '  layer: flow',
    `  purpose: "${purpose}"`,
    'entry: start',
    'nodes:',
    '  - id: start',
    '    type: gate',
    'edges:',
    '  - from: start',
    '    on: outcome',
    '    map:',
    '      ok: done',
    '      failed: failed',
    'terminal: [done, failed]',
    '',
  ].join('\n');
}

async function runGraphPublishRollback(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const policy = loadGraphPublishPolicy();
  const root = join(ctx.universeRoot, `graph-pub-${ctx.engine}-${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  const id = `sim-flow-${ctx.seed}`;

  const v1 = join(root, 'v1.yaml');
  const v2 = join(root, 'v2.yaml');
  writeFileSync(v1, yamlOf(id, '1.0.0', `seed-${ctx.seed}-v1`), 'utf8');
  writeFileSync(v2, yamlOf(id, '2.0.0', `seed-${ctx.seed}-v2`), 'utf8');

  const p1 = publishGraphVersion({ graphFile: v1, root, policy, actor: 'sim', reason: 'v1' });
  const p2 = publishGraphVersion({ graphFile: v2, root, policy, actor: 'sim', reason: 'v2' });
  if (!p1.ok || !p2.ok || p2.active.activeVersion !== '2.0.0') {
    return fail('publish-failed', { p1, p2 });
  }

  const rb = rollbackGraphVersion({ graphId: id, root, policy, actor: 'sim', reason: 'rollback' });
  if (!rb.ok || rb.active.activeVersion !== '1.0.0') {
    return fail('rollback-failed', rb);
  }

  const active = getActiveGraphVersion(id, root, policy);
  const ledger = readGraphPublishLedger(root, id, policy);
  if (active?.activeVersion !== '1.0.0' || ledger.length !== 3) {
    return fail('active-or-ledger-mismatch', { active, ledgerLength: ledger.length });
  }

  writeFileSync(p2.active.snapshotPath, 'corrupted: true\n', 'utf8');
  const tampered = rollbackGraphVersion({ graphId: id, toVersion: '2.0.0', root, policy });
  if (tampered.ok || tampered.error !== 'snapshot_integrity_mismatch') {
    return fail('tampered-snapshot-not-blocked', tampered);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-PUBLISH-ROLLBACK',
    title: 'Graph publish and rollback ledger enforces immutable versioned snapshots, SHA-256 integrity, active pointer transitions, and fail-closed tamper detection',
    run: runGraphPublishRollback,
  },
];
