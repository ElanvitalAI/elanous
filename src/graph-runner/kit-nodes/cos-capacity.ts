// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:cos-capacity` graph node handler (lazy-loaded kit).
import type { InProcessHandlerResult } from '../in-process-registry.js';
import { asString, type KitNodeRequest } from './shared.js';

const CAPACITY_ACTIONS = new Set(['verify', 'card']);

export async function runCosCapacityKitNode(req: KitNodeRequest): Promise<InProcessHandlerResult> {
  const { inputs, normalizedAction: action } = req;
  const evidence = { executor: 'kit', kit: 'cos-capacity', action };
  // Outside the contract the door answers with one line and never opens the state root.
  if (!CAPACITY_ACTIONS.has(action)) {
    return { ok: false, outcome: 'fail', error: `refused: ${action || 'empty action'} is outside verify|card`, evidence };
  }
  const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
  const { capacityGraphStep } = await import('../../kit/cos-capacity/supervisor.js');
  const result = capacityGraphStep(asString(inputs.stateRoot, elanousStateRoot()), action);
  return { ok: true, outcome: 'ok', result, evidence };
}
