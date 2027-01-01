// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:host-pick` graph node handler (in-process · zero shell).
import type { HostProbe } from '../../guardian-agent/hosts.js';
import { isRoutePurpose, pickHost, type ResourceFacts, type RoutePurpose } from '../../kit/resource-facts/index.js';
import type { InProcessHandlerResult } from '../in-process-registry.js';
import { asRecord, asString, type KitNodeRequest } from './shared.js';

export function runHostPickKitNode(req: KitNodeRequest): InProcessHandlerResult {
  const { inputs } = req;
  const rawPurpose = asString(inputs.purpose, 'pregate');
  if (!isRoutePurpose(rawPurpose)) {
    return { ok: false, outcome: 'fail', error: `kit:host-pick unsupported purpose '${rawPurpose}'`, evidence: { executor: 'kit', kit: 'host-pick' } };
  }
  const purpose: RoutePurpose = rawPurpose;
  const facts = inputs.facts as ResourceFacts | undefined;
  const exclude = Array.isArray(inputs.exclude) ? inputs.exclude.map(String) : undefined;
  const needCpu = typeof inputs.needCpu === 'number' && Number.isFinite(inputs.needCpu) ? inputs.needCpu : undefined;
  const probeMap = asRecord(inputs.probeMap) as Record<string, HostProbe | undefined>;
  const leaseFullList = Array.isArray(inputs.leaseFull) ? new Set(inputs.leaseFull.map(String)) : undefined;
  const picked = pickHost(purpose, {
    ...(req.stateRoot ? { stateRoot: req.stateRoot } : {}),
    ...(facts ? { facts } : {}),
    ...(exclude ? { exclude } : {}),
    ...(needCpu !== undefined ? { needCpu } : {}),
    ...(Object.keys(probeMap).length > 0 ? {
      probe: (host: string): HostProbe => probeMap[host] ?? { host, reachable: false, load1: null, ncpu: null, why: 'no probe fixture' },
    } : {}),
    ...(leaseFullList ? { leaseFull: leaseFullList } : {}),
  });
  return {
    ok: picked.host !== null,
    outcome: picked.host !== null ? 'ok' : 'fail',
    result: picked,
    ...(picked.host === null ? { error: picked.why } : {}),
    evidence: { executor: 'kit', kit: 'host-pick', purpose },
  };
}
