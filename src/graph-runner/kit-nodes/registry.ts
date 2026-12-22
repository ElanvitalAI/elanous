/**
 * HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: registry of in-process `kit:*` graph node handlers.
 * A new kit adds one module under `kit-nodes/` plus one line here — the dispatcher never changes.
 */
import { runPerceiveAv } from '../../kit/perceive-av/index.js';
import { createMotionLectureNode } from '../../kit/motion-lecture/digest.js';
import { runBottleneckDoctorKitNode } from './bottleneck-doctor.js';
import { runBrainSupplyKitNode } from './brain-supply.js';
import { runChaosDrillKitNode } from './chaos-drill.js';
import { runCosCapacityKitNode } from './cos-capacity.js';
import { runGitRefHygieneKitNode } from './git-ref-hygiene.js';
import { runHostPickKitNode } from './host-pick.js';
import { runLandEnqueueKitNode } from './land-enqueue.js';
import { runMailRouteKitNode } from './mail-route.js';
import { runPhaseGuardKitNode } from './phase-guard.js';
import { runReapKitNode } from './reap.js';
import { runReceiptKitNode } from './receipt.js';
import { runSecretLeaseKitNode } from './secret-lease.js';
import type { KitNodeHandler } from './shared.js';
import { runTriggerLockKitNode } from './trigger-lock.js';

export const KIT_NODE_HANDLERS: Readonly<Record<string, KitNodeHandler>> = Object.freeze({
  'git-ref-hygiene': runGitRefHygieneKitNode,
  receipt: runReceiptKitNode,
  'perceive-av': runPerceiveAv,
  'motion-lecture': createMotionLectureNode(),
  'host-pick': runHostPickKitNode,
  reap: runReapKitNode,
  'mail-route': runMailRouteKitNode,
  'trigger-lock': runTriggerLockKitNode,
  'secret-lease': runSecretLeaseKitNode,
  'phase-guard': runPhaseGuardKitNode,
  'cos-capacity': runCosCapacityKitNode,
  'bottleneck-doctor': runBottleneckDoctorKitNode,
  'chaos-drill': runChaosDrillKitNode,
  'brain-supply': runBrainSupplyKitNode,
  'land-enqueue': runLandEnqueueKitNode,
});

/** Own-property lookup only, so `toString` / `__proto__` stay unknown kits (as the former switch did). */
export function kitNodeHandler(kitName: string): KitNodeHandler | undefined {
  return Object.prototype.hasOwnProperty.call(KIT_NODE_HANDLERS, kitName) ? KIT_NODE_HANDLERS[kitName] : undefined;
}
