import { describe, expect, test } from 'bun:test';
import { dispatchGraphContract } from '../capabilities.js';
import type { InProcessHandlerContext } from '../in-process-registry.js';
import {
  CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
  createCloudResourceExecuteRegistry,
  loadCloudResourcePolicy,
  parseCloudResourcePolicy,
} from './cloud-resource.js';

function makeContext(nodeInput: Record<string, unknown>): InProcessHandlerContext {
  return {
    graphId: 'cloud-exec-test',
    runId: 'run-cloud-1',
    nodeId: 'exec-node',
    input: {},
    nodeInput,
    outputs: {},
  } as unknown as InProcessHandlerContext;
}

describe('CAP-PROVIDER-CLOUD-RESOURCE (GAP row 6)', () => {
  test('loads declarative YAML policy and rejects malformed policy inputs', () => {
    const policy = loadCloudResourcePolicy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.allowedActions.includes('start')).toBe(true);
    expect(policy.allowedActions.includes('stop')).toBe(true);
    expect(policy.forbiddenActions.includes('delete')).toBe(true);
    expect(() => parseCloudResourcePolicy(null)).toThrow();
    expect(() => parseCloudResourcePolicy({})).toThrow();
  });

  test('executes approved start/stop actions through dispatchGraphContract with source attribution', async () => {
    const invoked: Array<{ action: string; resourceId: string; ttlStopMinutes: number }> = [];
    const registry = createCloudResourceExecuteRegistry({
      actuator: (req) => {
        invoked.push({ action: req.action, resourceId: req.resourceId, ttlStopMinutes: req.ttlStopMinutes });
        return { ok: true, operationId: 'op-123', state: 'RUNNING' };
      },
    });

    const started = await dispatchGraphContract(
      CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
      makeContext({
        provider: 'gcp',
        action: 'start',
        resourceId: 'worker-vm-1',
        estimatedMonthlyUsd: 42,
        hitlApprovalId: 'dec-human-1',
      }),
      registry,
    );

    expect(started.ok).toBe(true);
    expect(started.outcome).toBe('done');
    expect(started.result).toMatchObject({
      executed: true,
      provider: 'gcp',
      action: 'start',
      resourceId: 'worker-vm-1',
      operationId: 'op-123',
    });
    expect((started.evidence as Record<string, unknown>)?.source).toBe('cloud-resource:gcp');
    expect(invoked).toHaveLength(1);

    const dry = await dispatchGraphContract(
      CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
      makeContext({
        provider: 'gcp',
        action: 'stop',
        resourceId: 'worker-vm-1',
        estimatedMonthlyUsd: 0,
        dryRun: true,
      }),
      registry,
    );
    expect(dry.ok).toBe(true);
    expect((dry.result as Record<string, unknown>)?.executed).toBe(false);
    expect(invoked).toHaveLength(1);
  });

  test('fails closed on forbidden delete, unknown cost, missing HITL approval for paid action, and TTL cap overflow with 0 actuator calls', async () => {
    let calls = 0;
    const policy = loadCloudResourcePolicy();
    const registry = createCloudResourceExecuteRegistry({
      policy,
      actuator: () => {
        calls += 1;
        return { ok: true };
      },
    });

    const delRes = await dispatchGraphContract(
      CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
      makeContext({ provider: 'gcp', action: 'delete', resourceId: 'vm-1', estimatedMonthlyUsd: 0 }),
      registry,
    );
    expect(delRes.ok).toBe(false);
    expect(delRes.error).toContain('ACTION_FORBIDDEN');

    const unknownCost = await dispatchGraphContract(
      CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
      makeContext({ provider: 'gcp', action: 'start', resourceId: 'vm-1' }),
      registry,
    );
    expect(unknownCost.ok).toBe(false);
    expect(unknownCost.error).toContain('COST_UNKNOWN');

    const noApproval = await dispatchGraphContract(
      CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
      makeContext({ provider: 'gcp', action: 'provision', resourceId: 'vm-2', estimatedMonthlyUsd: 15 }),
      registry,
    );
    expect(noApproval.ok).toBe(false);
    expect(noApproval.error).toContain('APPROVAL_REQUIRED');

    const ttlOverflow = await dispatchGraphContract(
      CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
      makeContext({
        provider: 'gcp',
        action: 'start',
        resourceId: 'vm-3',
        estimatedMonthlyUsd: 0,
        ttlStopMinutes: policy.maxTtlStopMinutes + 1,
      }),
      registry,
    );
    expect(ttlOverflow.ok).toBe(false);
    expect(ttlOverflow.error).toContain('TTL_EXCEEDED');

    expect(calls).toBe(0);
  });
});
