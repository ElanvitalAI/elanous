import { dispatchGraphContract } from '../../../graph-runner/capabilities.js';
import {
  CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
  createCloudResourceExecuteRegistry,
  loadCloudResourcePolicy,
} from '../../../graph-runner/capability-providers/cloud-resource.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runCapProviderCloudResourceSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadCloudResourcePolicy();
  let calls = 0;

  const registry = createCloudResourceExecuteRegistry({
    policy,
    actuator: (req) => {
      calls += 1;
      return { ok: true, operationId: `op-s${seed}-${calls}`, state: req.action === 'stop' ? 'STOPPED' : 'RUNNING' };
    },
  });

  const makeCtx = (nodeInput: Record<string, unknown>): InProcessHandlerContext =>
    ({
      graphId: `cloud-sim-s${seed}`,
      runId: `run-cloud-s${seed}`,
      nodeId: `node-cloud-s${seed}`,
      input: {},
      nodeInput,
      outputs: {},
    }) as unknown as InProcessHandlerContext;

  // 1. Delete forbidden -> 0 calls
  const blockedDelete = await dispatchGraphContract(
    CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
    makeCtx({ provider: 'gcp', action: 'delete', resourceId: `vm-s${seed}`, estimatedMonthlyUsd: 0 }),
    registry,
  );
  if (blockedDelete.ok || !blockedDelete.error?.includes('ACTION_FORBIDDEN')) {
    return { ok: false, reason: 'delete-not-blocked', diff: JSON.stringify(blockedDelete) };
  }

  // 2. Paid action without HITL -> 0 calls
  const blockedCost = await dispatchGraphContract(
    CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
    makeCtx({ provider: 'gcp', action: 'start', resourceId: `vm-s${seed}`, estimatedMonthlyUsd: 10 + seed }),
    registry,
  );
  if (blockedCost.ok || !blockedCost.error?.includes('APPROVAL_REQUIRED')) {
    return { ok: false, reason: 'hitl-not-enforced', diff: JSON.stringify(blockedCost) };
  }

  // 3. Approved paid start -> succeeds with source attribution
  const okStart = await dispatchGraphContract(
    CLOUD_RESOURCE_EXECUTE_CONTRACT_ID,
    makeCtx({
      provider: 'gcp',
      action: 'start',
      resourceId: `vm-s${seed}`,
      estimatedMonthlyUsd: 10 + seed,
      hitlApprovalId: `dec-s${seed}`,
    }),
    registry,
  );
  if (!okStart.ok || calls !== 1) {
    return { ok: false, reason: 'approved-start-failed', diff: JSON.stringify({ okStart, calls }) };
  }

  ctx.recorder.event('sup:cap-provider-cloud-resource', {
    seed,
    calls,
    source: (okStart.evidence as Record<string, unknown>)?.source,
  });

  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-CAP-PROVIDER-CLOUD-RESOURCE',
    title: 'CAP-PROVIDER-CLOUD-RESOURCE: cloud-resource.execute@1 safety gates and approved execution',
    run: runCapProviderCloudResourceSim,
  },
];
