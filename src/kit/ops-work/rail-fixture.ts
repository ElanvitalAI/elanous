// For ops tests whose synthetic install has no stage ledger or worker devices.
// The fleet graph scenes supply real canary handlers and capsule devices instead.
import type { InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';

export const healthyRailHandlers: InProcessHandlerRegistry = {
  'rail-canary': () => ({ ok: true, outcome: 'ok',
    result: { passed: 3, open: 1 }, evidence: { synthetic: true } }),
};
