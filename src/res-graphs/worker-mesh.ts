import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { isSpotFact } from '../kit/resource-facts/spot-fact.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { HOST_ROLES, type HostRole, type ResourceFacts } from '../kit/resource-facts/types.js';
import { readRemoteHosts } from '../nexus/host-registry/remote-hosts.js';

import { SPOT_POLICY_PATH as WORKER_MESH_POLICY_PATH } from '../kit/resource-facts/spot-tailnet.js';
export { WORKER_MESH_POLICY_PATH };

export interface WorkerMeshPolicy {
  readonly world_roles: readonly HostRole[];
}

export interface WorkerMeshPeer {
  readonly host: string;
  readonly address: string;
}

export function parseWorkerMeshPolicy(raw: unknown): WorkerMeshPolicy {
  const mesh = raw as Partial<WorkerMeshPolicy> | null;
  const roles = mesh?.world_roles;
  if (!mesh || Object.keys(mesh).some(key => key !== 'world_roles') ||
      !Array.isArray(roles) || roles.length === 0 ||
      !roles.every(role => HOST_ROLES.includes(role)) || new Set(roles).size !== roles.length) {
    throw new Error('mesh_peers must contain only a non-empty, unique world_roles list of known host roles');
  }
  return { world_roles: roles };
}

/** Only healthy, non-HQ workers qualify. Spot workers consume these peers. */
export function meshPeersFromWorld(roles: readonly string[], facts: Pick<ResourceFacts, 'hosts'> = resourceFacts()): string[] {
  return facts.hosts
    .filter(h => h.health === 'healthy' && !h.hq && !isSpotFact(h) && h.roles.some(role => roles.includes(role)))
    .map(h => h.host);
}

export function readWorkerMeshPeers(
  policy: WorkerMeshPolicy,
  facts: Pick<ResourceFacts, 'hosts'> = resourceFacts(),
  readHosts = readRemoteHosts,
): WorkerMeshPeer[] {
  const members = meshPeersFromWorld(policy.world_roles, { hosts: facts.hosts.filter(host => host.source === 'ledger') });
  if (!members.length) return [];
  const hosts = Object.values(readHosts());
  return members.map(host => {
    const matches = hosts.filter(record => record.host === host || record.aliases?.includes(host));
    if (matches.length !== 1) throw new Error(`Expected one Nexus SSH registry entry for mesh member ${host}`);
    return { host, address: matches[0]!.ssh.hostName };
  });
}

export function loadWorkerMeshPolicy(): WorkerMeshPolicy {
  const document = parse(readFileSync(resolve(import.meta.dir, '../..', WORKER_MESH_POLICY_PATH), 'utf8'));
  return parseWorkerMeshPolicy(document?.mesh_peers);
}
