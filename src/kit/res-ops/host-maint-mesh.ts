import { defaultSshTransport, probeHost, type HostExecDeps, type HostExecReceipt } from '../host-exec/index.js';
import { resourceFacts } from '../resource-facts/index.js';
import { workerHosts } from '../resource-facts/route.js';
import { appendResOpsLedger, assertValidActor } from './actor-ledger.js';

export interface HostMaintMeshInput {
  readonly stateRoot: string;
  readonly actor: string;
  readonly host: string;
  readonly peer: string;
  readonly onSourceHost?: boolean;
}

export interface HostMaintMeshResult {
  readonly action: 'mesh-check';
  readonly ok: boolean;
  readonly host: string;
  readonly peer: string;
  readonly reason: string;
  readonly receipt?: HostExecReceipt;
}

const workerAlias = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** Check one directed edge using the source worker's existing SSH identity. */
export function runHostMaintMeshCheck(input: HostMaintMeshInput, deps: HostExecDeps = {}): HostMaintMeshResult {
  const { stateRoot, host, peer } = input;
  const actor = assertValidActor(input.actor);
  const facts = deps.facts ?? resourceFacts();
  const workers = workerHosts({ facts: { ...facts, hosts: facts.hosts.filter(row => !row.state || row.state === 'active') } });
  const eligible = (alias: string) => workerAlias.test(alias) && workers.includes(alias);
  const refusal = !eligible(host) || !eligible(peer)
    ? 'Source and peer must be eligible registered workers'
    : host === peer ? 'Source and peer must be different workers' : undefined;
  const peerArgs = ['-n', '-S', 'none', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '--', peer, 'true'];
  const transport = deps.transport ?? defaultSshTransport;
  const receipt = refusal ? undefined : probeHost({
    host,
    command: ['ssh', ...peerArgs].join(' '),
  }, input.onSourceHost ? { ...deps, transport: request => transport({ ...request, sshArgs: peerArgs }) } : deps);
  const status = receipt?.status ?? 'host-refused';
  const ok = status === 'ok';
  const reason = refusal ?? receipt?.reason ?? (ok ? 'Worker SSH connection succeeded' : status);
  appendResOpsLedger(stateRoot, {
    actor, scriptId: 'host-maint', action: 'host-maint.mesh-check', target: host,
    status: ok ? 'ok' : status === 'host-refused' ? 'refused' : 'failed',
    reason, dryRun: false, detail: { peer, status },
    ...(receipt ? { at: receipt.at } : {}),
  });
  return { action: 'mesh-check', ok, host, peer, reason, ...(receipt ? { receipt } : {}) };
}
