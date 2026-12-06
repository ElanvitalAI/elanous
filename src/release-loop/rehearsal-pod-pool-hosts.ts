/**
 * REHEARSAL-POD-POOL-HOST-HARDCODE — declarative policy & resource-facts binding for
 * hard rehearsal `--pod-pool` overrides and `hard-mid` remote host selection.
 *
 * Host membership is never hardcoded here: approved gate hosts come from
 * `src/kit/resource-facts` (world registry ⊕ policy ⊕ defaults) or caller-supplied facts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resourceFacts, type HostFact, type HostRole, type ResourceFacts } from '../kit/resource-facts/index.js';
import { isValidGateHost } from '../self-implement/gate-remote.js';
import { parsePodPool, type PodPoolMember } from '../task-orchestrator/surfaces/pod-pool.js';

export interface RehearsalPodPoolHostPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly requireRegisteredGateHost: boolean;
  readonly forbidHqHost: boolean;
  readonly requireSingleIsolatedMember: boolean;
  readonly requireSshHostMatch: boolean;
  readonly requireContextHostBinding: boolean;
  readonly forbidMixedHosts: boolean;
  readonly allowExplicitHardMidRemote: boolean;
  readonly cloudVmBootWhenPaidHost: boolean;
  readonly contextHostPrefix: string;
  readonly requiredRole: HostRole;
}

export const REHEARSAL_POD_POOL_HOST_POLICY_PATH = resolve(
  import.meta.dir,
  '../..',
  'graphs/policies/rehearsal-pod-pool-hosts.yaml',
);

export function loadRehearsalPodPoolHostPolicy(policyPath = REHEARSAL_POD_POOL_HOST_POLICY_PATH): RehearsalPodPoolHostPolicy {
  if (!existsSync(policyPath)) throw new Error(`rehearsal host policy unavailable: ${policyPath}`);
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
    schema?: unknown;
    policy_id?: unknown;
    rules?: Record<string, unknown>;
  } | null;
  if (!raw || typeof raw !== 'object' || !raw.rules || typeof raw.rules !== 'object') throw new Error('invalid rehearsal host policy');
  const rules = raw.rules;
  const bool = (key: string): boolean => {
    if (typeof rules[key] !== 'boolean') throw new Error(`invalid rehearsal host policy: ${key}`);
    return rules[key] as boolean;
  };
  if (typeof raw.schema !== 'number' || typeof raw.policy_id !== 'string' || !raw.policy_id ||
      typeof rules.context_host_prefix !== 'string' || !rules.context_host_prefix ||
      typeof rules.required_role !== 'string' || !rules.required_role) throw new Error('invalid rehearsal host policy');
  return {
    schema: raw.schema,
    policyId: raw.policy_id,
    requireRegisteredGateHost: bool('require_registered_gate_host'),
    forbidHqHost: bool('forbid_hq_host'),
    requireSingleIsolatedMember: bool('require_single_isolated_member'),
    requireSshHostMatch: bool('require_ssh_host_match'),
    requireContextHostBinding: bool('require_context_host_binding'),
    forbidMixedHosts: bool('forbid_mixed_hosts'),
    allowExplicitHardMidRemote: bool('allow_explicit_hard_mid_remote'),
    cloudVmBootWhenPaidHost: bool('cloud_vm_boot_when_paid_host'),
    contextHostPrefix: rules.context_host_prefix,
    requiredRole: rules.required_role as HostRole,
  };
}

export interface RehearsalHostLookupOptions {
  readonly facts?: ResourceFacts;
  readonly approvedHosts?: readonly string[];
  readonly policy?: RehearsalPodPoolHostPolicy;
}

/** Registered hosts eligible for hard rehearsal execution, ordered by priority. */
export function registeredRehearsalGateHosts(opts: RehearsalHostLookupOptions = {}): HostFact[] {
  const policy = opts.policy ?? loadRehearsalPodPoolHostPolicy();
  const facts = opts.facts ?? resourceFacts();
  return [...facts.hosts]
    .filter((entry) => {
      if (policy.forbidHqHost && entry.hq) return false;
      if (!entry.roles.includes(policy.requiredRole)) return false;
      if (entry.paid && !entry.paidApproved) return false;
      return true;
    })
    .sort((a, b) => a.priority - b.priority || a.host.localeCompare(b.host));
}

/** Resolve the default cloud rehearsal host from registered resource facts (first paid gate host). */
export function defaultRehearsalCloudHost(opts: RehearsalHostLookupOptions = {}): string {
  const gateHosts = registeredRehearsalGateHosts(opts);
  const firstPaid = gateHosts.find((entry) => entry.paid);
  if (firstPaid) return firstPaid.host;
  const firstAny = gateHosts[0];
  if (firstAny) return firstAny.host;
  throw new Error('hard rehearsal requires at least one registered gate host in resource facts');
}

function findRegisteredGateHost(host: string, opts: RehearsalHostLookupOptions): HostFact | undefined {
  const lowered = host.toLowerCase();
  return registeredRehearsalGateHosts(opts).find((entry) => entry.host.toLowerCase() === lowered);
}

function isApprovedRehearsalHost(host: string, opts: RehearsalHostLookupOptions): { approved: boolean; fact?: HostFact } {
  const policy = opts.policy ?? loadRehearsalPodPoolHostPolicy();
  const facts = opts.facts ?? resourceFacts();
  const rawFact = facts.hosts.find((entry) => entry.host.toLowerCase() === host.toLowerCase());
  if (rawFact?.paid && !rawFact.paidApproved) return { approved: false, fact: rawFact };
  const fact = findRegisteredGateHost(host, opts);
  if (fact) return { approved: true, fact };
  if (opts.approvedHosts?.some((candidate) => candidate.toLowerCase() === host.toLowerCase())) {
    if (policy.forbidHqHost && rawFact?.hq) return { approved: false, fact: rawFact };
    return { approved: true, fact: rawFact };
  }
  return { approved: !policy.requireRegisteredGateHost };
}

export interface ResolvedHardMidHost {
  readonly host: string;
  readonly isCloudHost: boolean;
}

/** Resolve the `hard-mid` target host: honor an explicit approved `--remote`, else pick the default cloud gate host. */
export function resolveHardMidTargetHost(
  requestedRemote: string | undefined,
  opts: RehearsalHostLookupOptions = {},
): ResolvedHardMidHost {
  const policy = opts.policy ?? loadRehearsalPodPoolHostPolicy();
  if (!requestedRemote || !policy.allowExplicitHardMidRemote) {
    const host = defaultRehearsalCloudHost(opts);
    const fact = findRegisteredGateHost(host, opts);
    return { host, isCloudHost: policy.cloudVmBootWhenPaidHost ? (fact?.paid ?? true) : false };
  }
  const trimmed = requestedRemote.trim();
  if (!trimmed || !isValidGateHost(trimmed)) {
    throw new Error(`hard rehearsal target host is invalid: ${requestedRemote}`);
  }
  const check = isApprovedRehearsalHost(trimmed, opts);
  if (!check.approved) {
    throw new Error(`hard rehearsal target host ${trimmed} is not an approved registered gate host`);
  }
  const isCloudHost = policy.cloudVmBootWhenPaidHost ? (check.fact?.paid ?? false) : false;
  return { host: check.fact?.host ?? trimmed, isCloudHost };
}

export interface ValidatedRehearsalPodPool {
  readonly remote: string;
  readonly member: PodPoolMember;
  readonly isCloudHost: boolean;
}

/**
 * Validate an explicit `--pod-pool` override for hard rehearsal:
 * - remote must be an approved registered non-HQ gate host
 * - pool must isolate a single member (no empty or mixed-host pools)
 * - member SSH host must match `--remote`
 * - member context must identify `--remote`, either directly or as `pool-<host>`
 */
export function validateRehearsalPodPoolBinding(
  remote: string | undefined,
  podPool: string,
  opts: RehearsalHostLookupOptions = {},
): ValidatedRehearsalPodPool {
  const policy = opts.policy ?? loadRehearsalPodPoolHostPolicy();
  const trimmedRemote = remote?.trim();
  if (!trimmedRemote || !isValidGateHost(trimmedRemote)) {
    throw new Error('hard rehearsal --pod-pool override requires a valid registered --remote host');
  }
  const hostCheck = isApprovedRehearsalHost(trimmedRemote, opts);
  if (!hostCheck.approved) {
    throw new Error(`hard rehearsal --pod-pool remote ${trimmedRemote} is not an approved registered gate host`);
  }
  const canonicalRemote = hostCheck.fact?.host ?? trimmedRemote;
  const members = parsePodPool(podPool);
  if (policy.requireSingleIsolatedMember && members.length !== 1) {
    throw new Error(`hard rehearsal --pod-pool must isolate exactly one ${canonicalRemote} Pod member`);
  }
  const member = members[0];
  if (!member) {
    throw new Error(`hard rehearsal --pod-pool must isolate exactly one ${canonicalRemote} Pod member`);
  }
  if (policy.forbidMixedHosts) {
    const uniqueHosts = new Set(members.map((entry) => entry.sshHost ?? ''));
    if (uniqueHosts.size !== 1) {
      throw new Error(`hard rehearsal --pod-pool must not mix multiple hosts for --remote ${canonicalRemote}`);
    }
  }
  if (policy.requireSshHostMatch && member.sshHost !== canonicalRemote) {
    throw new Error(`hard rehearsal --pod-pool must isolate exactly one ${canonicalRemote} Pod member`);
  }
  if (!member.context || /\s/.test(member.context)) {
    throw new Error(`hard rehearsal --pod-pool context is missing or invalid for --remote ${canonicalRemote}`);
  }
  if (policy.requireContextHostBinding) {
    const contextHost = member.context.startsWith(policy.contextHostPrefix)
      ? member.context.slice(policy.contextHostPrefix.length) : member.context;
    if (!contextHost || contextHost !== canonicalRemote) {
      throw new Error(`hard rehearsal --pod-pool context ${member.context} does not match --remote ${canonicalRemote}`);
    }
  }
  const isCloudHost = policy.cloudVmBootWhenPaidHost ? (hostCheck.fact?.paid ?? false) : false;
  return { remote: canonicalRemote, member, isCloudHost };
}
