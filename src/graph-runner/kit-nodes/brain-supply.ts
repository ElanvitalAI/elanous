// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:brain-supply` graph node handler (src/kit/brain-door · GUARDIAN-BRAIN-ROUTER).
import type { InProcessHandlerResult } from '../in-process-registry.js';
import type { KitNodeRequest } from './shared.js';

export async function runBrainSupplyKitNode(req: KitNodeRequest): Promise<InProcessHandlerResult> {
  const action = req.normalizedAction;
  const { liveSupplyPorts, runBrainSupplyNode } = await import('../../kit/brain-door/supply-node.js');
  const r = await runBrainSupplyNode(action, req.inputs, liveSupplyPorts());
  return { ok: r.ok, outcome: r.outcome, result: r.result, ...(r.error ? { error: r.error } : {}), evidence: { executor: 'kit', kit: 'brain-supply', action } };
}
