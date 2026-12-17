import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadVmLeases, loadVmPolicy, requestVm, tickVmLeases } from '../../../res-graphs/vm-lease.js';
import { azureVmCloud, type AzRunner } from '../../../res-graphs/vm-lease-azure.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEASE-AZURE-ERROR-SURFACE',
  title: 'Azure Spot quota survives a consumed response and records the policy retry',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'leases');
    const policy = loadVmPolicy();
    const now = () => new Date('2026-12-18T00:00:00Z');
    requestVm(root, policy, {
      provider: 'azure', os: 'windows11', size: 'Standard_D4s_v5', ttlMin: 120, budgetUsd: null,
      reason: 'Spot quota simulation', requester: 'OP', subscription: 'sub-sim-0000', egressIp: '198.51.100.7',
    }, now());
    const { id } = loadVmLeases(root)[0]!;
    const creates: string[][] = [];
    const run: AzRunner = (args) => {
      switch (args.slice(0, 2).join(' ')) {
        case 'group show':
          return { status: 0, stdout: JSON.stringify({ id: 'rg', tags: { owner: 'guardian-lease', lease: id } }), stderr: '' };
        case 'vm show':
          return { status: 1, stdout: '', stderr: 'ResourceNotFound' };
        case 'vm create':
          creates.push(['-l', '--size', '--priority'].map(flag => args[args.indexOf(flag) + 1]!));
          return {
            status: 1,
            stdout: 'ERROR: (QuotaExceeded) Quota exceeded for lowPriorityCores. Current Limit: 3, Current Usage: 0, Additional Required: 4',
            stderr: 'Traceback (most recent call last):\nRuntimeError: The content for this response was already consumed',
          };
        default: throw new Error('Unexpected Azure operation');
      }
    };
    const vault = new Map<string, string>();
    const deps = { policy, now, cloud: azureVmCloud(run, () => null), secrets: {
      set: (key: string, value: string) => { vault.set(key, value); },
      get: (key: string) => vault.get(key), delete: (key: string) => { vault.delete(key); },
    } };
    tickVmLeases(root, deps);
    const row = loadVmLeases(root)[0]!;
    const receipts = readFileSync(join(root, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(r => r.id === id && ['quota-fallback', 'failed'].includes(r.event));
    ctx.recorder.event('quota-refusal', { state: row.state, failReason: row.failReason, receipts });
    try {
      assert.equal(row.state, 'failed');
      assert.deepEqual(receipts.map(r => r.event), ['quota-fallback', 'failed']);
      const [transition, failure] = receipts;
      assert.deepEqual([transition.fromSize, transition.toSize, transition.priority], ['Standard_D4s_v5', 'Standard_D2s_v5', 'spot']);
      for (const reason of [row.failReason, transition.reason, failure.reason]) {
        assert.match(reason, /QuotaExceeded.*lowPriorityCores.*Current Limit: 3\b.*Additional Required: 4\b/);
        assert.doesNotMatch(reason, /already consumed/i);
      }
      tickVmLeases(root, deps);
      ctx.recorder.event('spot-attempts', { creates });
      assert.deepEqual(creates, [['koreacentral', 'Standard_D4s_v5', 'Spot'], ['koreacentral', 'Standard_D2s_v5', 'Spot']]);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    }
  },
}];
