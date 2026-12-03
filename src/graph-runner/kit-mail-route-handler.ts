import { mailBypassesWindow, type P0Probe } from '../kit/mail-route/policy.js';
import type { InProcessHandler } from './in-process-registry.js';

/** In-process adapter for the existing mail routing urgency policy. */
export const kitMailRouteHandler: InProcessHandler = ({ input }) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, outcome: 'error', error: 'mail-route input must be an object' };
  }
  const probe = input as Record<string, unknown>;
  if ((probe.body != null && typeof probe.body !== 'string') ||
      (probe.goal != null && typeof probe.goal !== 'string') ||
      (probe.crownDirective != null && typeof probe.crownDirective !== 'string') ||
      (probe.priority != null && (typeof probe.priority !== 'number' || !Number.isFinite(probe.priority))) ||
      (probe.refs != null && (!Array.isArray(probe.refs) || !probe.refs.every((ref: unknown) => typeof ref === 'string')))) {
    return { ok: false, outcome: 'error', error: 'invalid mail-route input' };
  }
  return { ok: true, outcome: 'done', result: { bypass: mailBypassesWindow(probe as P0Probe) }, evidence: { policy: 'mail-route' } };
};
