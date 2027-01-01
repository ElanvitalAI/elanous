import { pickHost, type HostProbe } from '../guardian-agent/hosts.js';
import type { InProcessHandler } from './in-process-registry.js';
import { recordHostDispatch } from '../kit/resource-facts/host-spread.js';

/** Select from caller-supplied measured facts; never probe, start or reserve hosts. */
export const kitHostPickHandler: InProcessHandler = ({ input, stateRoot }) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, outcome: 'error', error: 'host-pick input must be an object' };
  const probes = (input as Record<string, unknown>).probes;
  if (!Array.isArray(probes) || !probes.every((p: unknown) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
    const v = p as Record<string, unknown>;
    return typeof v.host === 'string' && v.host.length > 0 && typeof v.reachable === 'boolean' &&
      (v.load1 === null || (typeof v.load1 === 'number' && Number.isFinite(v.load1) && v.load1 >= 0)) &&
      (v.ncpu === null || (typeof v.ncpu === 'number' && Number.isInteger(v.ncpu) && v.ncpu > 0)) &&
      (v.reserved === undefined || typeof v.reserved === 'boolean') &&
      (v.paid === undefined || typeof v.paid === 'boolean');
  })) return { ok: false, outcome: 'error', error: 'invalid host-pick probes' };
  // The graph input is not authority to use paid hosts. Ignore caller-paid overrides
  // for known fleet hosts too, so a paid host cannot masquerade as free.
  const facts = (probes as HostProbe[]).map(({ paid, ...probe }) => ({ ...probe, ...(paid === true ? { paid: true } : {}) }));
  const result = pickHost(facts);
  if (result.host !== null && !recordHostDispatch(result.host, 'graph-host-pick', { stateRoot })) {
    return { ok: false, outcome: 'error', error: 'host selection could not be recorded', evidence: { policy: 'host-pick' } };
  }
  return result.host === null
    ? { ok: false, outcome: 'error', error: result.why, result, evidence: { policy: 'host-pick' } }
    : { ok: true, outcome: 'done', result, evidence: { policy: 'host-pick' } };
};
