import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadGuardianDelegationPolicy,
  planGuardianDelegations,
  type DelegationFinding,
} from './index.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('GUARDIAN-DELEGATION-RULE', () => {
  test('parses policy YAML cleanly and rejects malformed policy values', () => {
    const policy = loadGuardianDelegationPolicy();
    expect(policy.version).toBe(1);
    expect(policy.subs.map((s) => s.id)).toEqual([
      'pulse',
      'lease',
      'fuel',
      'keys',
      'macrophage',
      'patrol',
      'post',
      'host-baseline',
      'quartermaster',
    ]);

    const dir = mkdtempSync(join(tmpdir(), 'guardian-del-pol-'));
    tempDirs.push(dir);
    const badFile = join(dir, 'bad.yaml');
    writeFileSync(badFile, 'version: 1\nbody_queue_budget: -1\n', 'utf8');
    expect(() => loadGuardianDelegationPolicy(badFile)).toThrow('body_queue_budget');
  });

  test('routes 4 U1 events to their declared subs, keeps E1 cross-domain on body, and escalates ratio past budget', () => {
    const policy = loadGuardianDelegationPolicy();
    const now = new Date('2026-12-09T06:00:00Z');
    const findings: DelegationFinding[] = [
      { id: 'spot', summary: 'missing-ledger spot', domains: ['missing-ledger-spot'] },
      { id: 'els', summary: 'retired host in els hosts', domains: ['retired-els-host'] },
      { id: 'infra', summary: 'repeated infra failure', domains: ['repeated-infra-failure'] },
      { id: 'wt', summary: 'orphan worktree', domains: ['orphan-worktree'] },
      { id: 'cross', summary: 'spans lease and fuel', domains: ['host-overload', 'fuel-90'] },
      { id: 'assist', summary: 'deferrable pressure item', domains: ['placement'], preferBodyWhenUnderBudget: true },
    ];

    const under = planGuardianDelegations({ now, findings, bodyQueueCount: policy.bodyQueueBudget, policy });
    const over = planGuardianDelegations({ now, findings, bodyQueueCount: policy.bodyQueueBudget + 1, policy });

    const byId = new Map(under.prescriptions.map((r) => [r.findingId, r]));
    expect(byId.get('spot')?.owner).toBe('quartermaster');
    expect(byId.get('els')?.owner).toBe('host-baseline');
    expect(byId.get('infra')?.owner).toBe('patrol');
    expect(byId.get('wt')?.owner).toBe('macrophage');
    expect(byId.get('spot')?.verify.length ? true : false).toBe(true);
    expect(byId.get('spot')?.due).toBeTruthy();

    expect(under.keptByBody.find((k) => k.findingId === 'cross')?.reason).toBe('cross-domain');
    expect(byId.has('cross')).toBe(false);
    expect(over.delegationRatio > under.delegationRatio).toBe(true);
  });
});
