/**
 * SIM-WORLD scenario: SUP-REHEARSAL-POD-POOL-HOST-HARDCODE
 * Exercises approved alternate host selection for `hard-mid` and isolated `--pod-pool` binding,
 * verifying context·SSH·Pod identity isolation and fail-closed refusal of mixed, unregistered,
 * HQ, and context-mismatched pools across deterministic seeds.
 */
import { resourceFacts, type HostFact, type ResourceFacts } from '../../../kit/resource-facts/index.js';
import {
  loadRehearsalPodPoolHostPolicy,
  resolveHardMidTargetHost,
  validateRehearsalPodPoolBinding,
} from '../../../release-loop/rehearsal-pod-pool-hosts.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function makeFact(host: string, overrides: Partial<HostFact> = {}): HostFact {
  return {
    host,
    roles: ['test', 'gate', 'burst'],
    paid: true,
    paidApproved: true,
    hq: false,
    health: 'healthy',
    priority: 10,
    ncpu: 16,
    note: null,
    source: 'ledger',
    ...overrides,
  };
}

async function runRehearsalPodPoolHostHardcodeSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadRehearsalPodPoolHostPolicy();
  const primaryHost = `sim-cloud-primary-${seed}`;
  const altHost = `sim-cloud-alt-${seed}`;
  const localHost = `sim-local-gate-${seed}`;
  const hqHost = `sim-hq-${seed}`;
  const rogueHost = `sim-rogue-${seed}`;
  const unapprovedHost = `sim-unapproved-${seed}`;

  const facts: ResourceFacts = {
    ...resourceFacts(),
    hosts: [
      makeFact(localHost, { roles: ['test', 'gate'], paid: false, priority: 1 }),
      makeFact(hqHost, { roles: ['hand', 'gate'], paid: false, hq: true, priority: 2 }),
      makeFact(primaryHost, { priority: 10 }),
      makeFact(altHost, { priority: 11 }),
      makeFact(unapprovedHost, { priority: 0, paidApproved: false }),
    ],
  };

  const resolvedDefault = resolveHardMidTargetHost(undefined, { facts, policy });
  const resolvedAlt = resolveHardMidTargetHost(altHost, { facts, policy });
  const validPool = `pool-${altHost}@${altHost}:12#k3d-elanous-registry:5050`;
  const validated = validateRehearsalPodPoolBinding(altHost, validPool, { facts, policy });

  const refused = (fn: () => unknown): boolean => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };

  const checks = {
    policyLoaded: policy.policyId === 'rehearsal-pod-pool-hosts' && policy.requireContextHostBinding,
    defaultCloudResolved: resolvedDefault.host === primaryHost && resolvedDefault.isCloudHost === true,
    altHardMidResolved: resolvedAlt.host === altHost && resolvedAlt.isCloudHost === true,
    altPoolValidated: validated.remote === altHost && validated.member.context === `pool-${altHost}` && validated.member.sshHost === altHost,
    refusedMixed: refused(() => validateRehearsalPodPoolBinding(altHost, `pool-${altHost}@${altHost}:12,pool-${primaryHost}@${primaryHost}:12`, { facts, policy })),
    refusedUnregistered: refused(() => validateRehearsalPodPoolBinding(rogueHost, `pool-${rogueHost}@${rogueHost}:12`, { facts, policy })),
    refusedUnapproved: refused(() => resolveHardMidTargetHost(unapprovedHost, { facts, policy, approvedHosts: [unapprovedHost] })) &&
      refused(() => validateRehearsalPodPoolBinding(unapprovedHost, `pool-${unapprovedHost}@${unapprovedHost}:12`, { facts, policy })),
    refusedUnprefixedMismatch: refused(() => validateRehearsalPodPoolBinding(altHost, `other-context@${altHost}:12`, { facts, policy })),
    refusedHq: refused(() => resolveHardMidTargetHost(hqHost, { facts, policy })),
    refusedContextMismatch: refused(() => validateRehearsalPodPoolBinding(altHost, `pool-${primaryHost}@${altHost}:12`, { facts, policy })),
    refusedMissingSshHost: refused(() => validateRehearsalPodPoolBinding(altHost, `pool-${altHost}:12`, { facts, policy })),
  };

  if (!Object.values(checks).every(Boolean)) {
    return { ok: false, reason: 'rehearsal-pod-pool-host-binding-check-failed', diff: JSON.stringify(checks) };
  }

  ctx.recorder.event('sup:rehearsal-pod-pool-host-hardcode', {
    seed,
    defaultHost: resolvedDefault.host,
    altHost: resolvedAlt.host,
    validatedRemote: validated.remote,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-REHEARSAL-POD-POOL-HOST-HARDCODE',
    title: 'REHEARSAL-POD-POOL-HOST-HARDCODE: approved alternate host hard-mid & pod-pool binding',
    run: runRehearsalPodPoolHostHardcodeSim,
  },
];
