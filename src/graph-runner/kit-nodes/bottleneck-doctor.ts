// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:bottleneck-doctor` graph node handler (lazy-loaded kit).
import type { InProcessHandlerResult } from '../in-process-registry.js';
import type { KitNodeRequest } from './shared.js';

export async function runBottleneckDoctorKitNode(req: KitNodeRequest): Promise<InProcessHandlerResult> {
  const { runDoctorKit } = await import('../../kit/bottleneck-doctor/node.js');
  return runDoctorKit(req.normalizedAction, req.inputs, req.root);
}
