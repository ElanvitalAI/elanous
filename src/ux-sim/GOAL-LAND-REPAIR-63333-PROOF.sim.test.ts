import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';

test('role authority and fallback run through both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63333-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-63333', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-63333-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('policy fallback is not a disagreement when the ledger has no role declaration', () => {
  const facts = resolveFacts({
    actors: [{ id: 'host:beta', kind: 'host', host: 'beta', declaredState: 'live', state: 'live', reason: null, meta: {} }],
    policy: { hosts: { beta: { roles: ['hand'] } } },
  });
  expect(facts.hosts.find(host => host.host === 'beta')?.roles).toEqual(['hand']);
  expect(facts.warnings.filter(warning => warning.startsWith('host roles disagree for beta:'))).toEqual([]);
});

test('an unrecognized ledger role tag still declares an authoritative empty role set', () => {
  const facts = resolveFacts({
    actors: [{ id: 'host:beta', kind: 'host', host: 'beta', declaredState: 'live', state: 'live', reason: null, meta: { tags: ['role:unknown'] } }],
    policy: { hosts: { beta: { roles: ['hand'] } } },
  });
  expect(facts.hosts.find(host => host.host === 'beta')?.roles).toEqual([]);
  expect(facts.warnings.filter(warning => warning.startsWith('host roles disagree for beta:'))).toEqual([
    'host roles disagree for beta: ledger=[] policy=["hand"]',
  ]);
});

test('an explicit empty ledger role list remains authoritative and reports disagreement', () => {
  const facts = resolveFacts({
    actors: [{ id: 'host:beta', kind: 'host', host: 'beta', declaredState: 'live', state: 'live', reason: null, meta: { roles: [] } }],
    policy: { hosts: { beta: { roles: ['hand'] } } },
  });
  expect(facts.hosts.find(host => host.host === 'beta')?.roles).toEqual([]);
  expect(facts.warnings.filter(warning => warning.startsWith('host roles disagree for beta:'))).toEqual([
    'host roles disagree for beta: ledger=[] policy=["hand"]',
  ]);
});
