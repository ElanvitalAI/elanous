// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:mail-route` graph node handler (in-process · zero shell).
import { routeHandBlock } from '../../kit/mail-route/index.js';
import type { InProcessHandlerResult } from '../in-process-registry.js';
import { asString, type KitNodeRequest } from './shared.js';

export function runMailRouteKitNode(req: KitNodeRequest): InProcessHandlerResult {
  const { inputs } = req;
  const seat = asString(inputs.seat, 'WORKER-1');
  const defaultTo = asString(inputs.defaultTo, 'OP');
  const cause = asString(inputs.cause) || undefined;
  const reason = asString(inputs.reason) || undefined;
  const detail = asString(inputs.detail) || undefined;
  const cell = asString(inputs.cell) || undefined;
  const routed = routeHandBlock({ seat, defaultTo, cause, reason, detail, cell });
  return {
    ok: true,
    outcome: 'ok',
    result: routed,
    evidence: { executor: 'kit', kit: 'mail-route', root: routed.root },
  };
}
