import type { EvaluatePracticePcFallback } from './practice-pc-fallback-contract.js';

export const evaluatePracticePcFallback: EvaluatePracticePcFallback = (policy, events) => {
  const deadline = Date.parse(policy.closesAt);
  const { vmIds } = policy;
  if (!Number.isFinite(deadline) || !policy.hostId?.trim() || !policy.version?.trim()
    || (vmIds !== undefined && (!Array.isArray(vmIds) || vmIds.length !== 3
      || !vmIds.every(id => typeof id === 'string' && id.length > 0 && id === id.trim())
      || new Set(vmIds.map(id => id.toLowerCase())).size !== 3))) {
    throw new Error('Expected a deadline, host, release version, and three distinct VM IDs');
  }

  let arrived = false;
  const passing = new Set<string>();
  for (const event of events) {
    if (!event || typeof event.attachment !== 'string' || !event.attachment.trim()
      || typeof event.at !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(event.at)
      || !(Date.parse(event.at) <= deadline)) continue;
    if (event.kind === 'practice-pcs-arrived') arrived = true;
    if (event.kind === 'desktop-smoke' && event.hostId === policy.hostId
      && event.version === policy.version && vmIds?.includes(event.vmId)
      && event.install === 'passed' && event.launch === 'passed') {
      passing.add(event.vmId);
    }
  }
  const passedVmIds = (vmIds ?? []).filter(id => passing.has(id));
  const missingVmIds = (vmIds ?? []).filter(id => !passing.has(id));
  return {
    outcome: arrived ? 'practice-pcs-arrived' : passedVmIds.length === 3 ? 'fallback-ready' : 'pending',
    passedVmIds,
    missingVmIds,
  };
};
