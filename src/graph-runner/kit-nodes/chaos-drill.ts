// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:chaos-drill` graph node handler (lazy-loaded kit).
import type { InProcessHandlerResult } from '../in-process-registry.js';
import type { KitNodeRequest } from './shared.js';

export async function runChaosDrillKitNode(req: KitNodeRequest): Promise<InProcessHandlerResult> {
  const { runChaosKit } = await import('../../kit/chaos-drill/node.js');
  return runChaosKit(req.normalizedAction, req.inputs, req.root);
}
