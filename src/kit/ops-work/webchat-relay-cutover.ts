export interface RelayCutoverPolicy {
  sourceHost: string;
  destinationProject: string;
  pinPrefix: string;
  maxAgeSeconds: number;
}

export interface RelayCutoverObservation {
  observedAt: string;
  originalPins: string[];
  source: { host: string; remainingDependencies: string[] };
  pins: Array<{
    name: string;
    project: string;
    publicRequestSucceeded: boolean;
    servedFromHost: string;
  }>;
}

export interface RelayCutoverVerdict {
  ready: boolean;
  blockers: string[];
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function checkRelayCutover(
  policyInput: unknown,
  observation: unknown,
  now: number,
): RelayCutoverVerdict {
  const { sourceHost, destinationProject, pinPrefix, maxAgeSeconds } = record(policyInput);
  if (!nonempty(sourceHost) || !nonempty(destinationProject) || !nonempty(pinPrefix)
    || typeof maxAgeSeconds !== 'number' || !Number.isFinite(maxAgeSeconds) || maxAgeSeconds <= 0) {
    return { ready: false, blockers: ['Supply valid relay cutover policy.'] };
  }

  const { observedAt, originalPins, source, pins } = record(observation);
  const observed = typeof observedAt === 'string' ? Date.parse(observedAt) : NaN;
  const age = now - observed;
  const blockers: string[] = [];
  if (!Number.isFinite(age) || age < 0 || age > maxAgeSeconds * 1000) {
    blockers.push('Collect a fresh cutover observation.');
  }

  const { host, remainingDependencies } = record(source);
  if (host !== sourceHost || !Array.isArray(remainingDependencies) || remainingDependencies.length !== 0) {
    blockers.push('Confirm that the source host has no remaining dependencies.');
  }

  if (!Array.isArray(originalPins) || originalPins.length !== 2 || new Set(originalPins).size !== 2
    || !originalPins.every(name => nonempty(name) && name.startsWith(pinPrefix) && name.length > pinPrefix.length)) {
    blockers.push('Supply the two distinct relay pin names from the pre-cutover inventory.');
  } else {
    const routes = Array.isArray(pins) ? pins.map(record) : [];
    for (const name of originalPins) {
      const matches = routes.filter(route => route.name === name);
      const route = matches[0];
      if (matches.length !== 1 || route.project !== destinationProject || route.publicRequestSucceeded !== true
        || !nonempty(route.servedFromHost) || route.servedFromHost === sourceHost) {
        blockers.push(`Verify public traffic for ${name} reaches the destination project independently of the source host.`);
      }
    }
  }

  return { ready: blockers.length === 0, blockers };
}
