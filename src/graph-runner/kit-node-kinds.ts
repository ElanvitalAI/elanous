/**
 * KIT-AS-NODE-KIND (0.4.2 P1 · owner OP):
 * In-process executor for first-class `kit:*` graph node kinds (zero shell execution).
 * HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: each kit's handler lives in `./kit-nodes/<kit>.ts` and is wired
 * through `./kit-nodes/registry.ts`; this file only normalizes the request and dispatches.
 *   - `kit:receipt`      (src/kit/receipt — gate.run / write / append / read / rollup)
 *   - `kit:host-pick`    (src/kit/resource-facts — pickHost)
 *   - `kit:reap`         (src/kit/reap — planReap / reapWithReceipt)
 *   - `kit:mail-route`   (src/kit/mail-route — routeHandBlock)
 *   - `kit:trigger-lock` (src/kit/tick-lock — acquireTickLock)
 *   - `kit:secret-lease` (src/kit/credential-keeper + src/kit/guard — metadata & host-lease check, never exposes tokens)
 *   - `kit:brain-supply` (src/kit/brain-door — the guardian's brain probes ⊕ survey · GUARDIAN-BRAIN-ROUTER)
 */
import type { InProcessHandlerResult } from './in-process-registry.js';
import { kitNodeHandler } from './kit-nodes/registry.js';
import { asString, type ExecuteKitNodeInput } from './kit-nodes/shared.js';

export type { ExecuteKitNodeInput } from './kit-nodes/shared.js';

export const BUILTIN_KIT_NODE_NAMES = [
  'motion-lecture',
  'receipt',
  'perceive-av',
  'host-pick',
  'reap',
  'mail-route',
  'trigger-lock',
  'secret-lease',
  'phase-guard',
  'brain-supply',
  'cos-capacity',
  'git-ref-hygiene',
  'land-enqueue',
] as const;

export type BuiltinKitNodeName = typeof BUILTIN_KIT_NODE_NAMES[number];

/** Execute one built-in `kit:*` graph node strictly in-process (zero bash/shell invocation). */
export async function executeKitNode(req: ExecuteKitNodeInput): Promise<InProcessHandlerResult> {
  const { kitName, inputs } = req;
  const normalizedAction = asString(inputs.action, req.action ?? '').toLowerCase();
  const handler = kitNodeHandler(kitName);
  if (!handler) {
    return {
      ok: false,
      outcome: 'fail',
      error: `unknown kit node '${kitName}'`,
      evidence: { executor: 'kit', kit: kitName },
    };
  }
  return handler({ ...req, normalizedAction });
}
