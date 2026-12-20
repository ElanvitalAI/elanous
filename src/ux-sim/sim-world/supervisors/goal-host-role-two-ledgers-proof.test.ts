import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { resetResourceFactsCache, resolveFacts, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { liveLaneHosts, liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';

test('supervisors/GOAL-HOST-ROLE-TWO-LEDGERS-PROOF · registry tags admit and withdraw an owned host', () => {
  const root = mkdtempSync(join(tmpdir(), 'role-lanes-'));
  const host = basename(root).toLowerCase();
  const ledgerPath = join(root, 'ledger.jsonl');
  const previous = { RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER, RESOURCE_FACTS_POLICY: process.env.RESOURCE_FACTS_POLICY };
  process.env.RESOURCE_FACTS_LEDGER = ledgerPath;
  process.env.RESOURCE_FACTS_POLICY = join(root, 'policy.json');
  try {
    const reason = 'synthetic lane membership';
    const tags = ['role:gate', 'role:test', 'role:test-shard'];
    const { land, test } = liveStageSlotsPolicy().stages;
    const tick = () => {
      const fact = resourceFacts({ fresh: true }).hosts.find(f => f.host === host)!;
      const lanes = [land, test].map(stage => liveLaneHosts(stage!.remoteLane!.routePurpose).find(h => h.host === host)?.ok);
      return { roles: fact.roles, lanes };
    };
    expect(writeHost({ host, reason, op: 'add', kind: 'host', by: 'GUARDIAN', health: 'ready',
      addTags: ['billing:owned', 'role:browser'] }, { ledgerPath }).result).toBe('applied');
    expect(tick()).toEqual({ roles: [], lanes: [undefined, undefined] });
    const tag = { host, reason, op: 'tag', by: 'CROWN' } as const;
    expect(writeHost({ ...tag, addTags: tags }, { ledgerPath }).result).toBe('applied');
    expect(tick()).toEqual({ roles: ['gate', 'test', 'test-shard'], lanes: [true, true] });
    expect(writeHost({ ...tag, removeTags: tags }, { ledgerPath }).result).toBe('applied');
    expect(tick()).toEqual({ roles: [], lanes: [undefined, undefined] });
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});

test('guardian roles survive alongside declared and implied roles without duplicates', () => {
  const host = crypto.randomUUID();
  const facts = resolveFacts({ policy: null, ledger: null, actors: [{
    id: `host:${host}`, host, kind: 'host', declaredState: 'on', state: 'active', reason: null,
    meta: { roles: ['review', 'gate'], tags: ['role:gate', 'role:test'] },
  }] });
  expect(facts.hosts[0]!.roles).toEqual(['gate', 'review', 'test', 'test-shard']);
});
