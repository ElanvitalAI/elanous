import { spawnSync } from 'node:child_process';
import { defaultSshTransport, execOnHost, probeHost, type HostExecDeps, type HostExecReceipt } from '../host-exec/index.js';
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

export interface HostMaintMeshRepairResult {
  readonly action: 'mesh-repair';
  readonly ok: boolean;
  readonly repaired: boolean;
  readonly host: string;
  readonly peer: string;
  readonly reason: string;
  readonly missingRight?: string;
  readonly pinned?: boolean;
  readonly receipt?: HostExecReceipt;
}

const workerAlias = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

function peerProbeArgs(peer: string): readonly string[] {
  return ['-n', '-S', 'none', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '--', peer, 'true'];
}

function probeMeshEdge(host: string, peer: string, onSourceHost: boolean | undefined, deps: HostExecDeps): HostExecReceipt {
  const peerArgs = peerProbeArgs(peer);
  const transport = deps.transport ?? defaultSshTransport;
  return probeHost({
    host,
    command: ['ssh', ...peerArgs].join(' '),
  }, onSourceHost ? { ...deps, transport: request => transport({ ...request, sshArgs: peerArgs }) } : deps);
}

/** Identify a missing permission/key right from a failed SSH probe or repair receipt. */
export function classifyMissingMeshRight(receipt: Pick<HostExecReceipt, 'stderr' | 'reason'> | undefined): string | undefined {
  if (!receipt) return undefined;
  const text = `${receipt.stderr}\n${receipt.reason ?? ''}`;
  if (/permission denied\s*\([^)]*publickey|\bpublickey\b|authentication failed/iu.test(text)) {
    return 'authorized_keys: peer missing existing worker public key';
  }
  if (/authorized_keys/iu.test(text)) return 'authorized_keys: access path change requires operator right';
  if (/no such identity|identity file .* not (?:found|accessible)|no identities/iu.test(text)) {
    return 'ssh-identity: existing worker key missing or unreadable';
  }
  if (/permission denied|operation not permitted|eacces|read-only file system/iu.test(text)) {
    return 'ssh-files: insufficient filesystem permission on worker';
  }
  if (/missing right[:\s]/iu.test(text)) {
    const match = /missing right[:\s]+([^\r\n]+)/iu.exec(text);
    return match?.[1]?.trim() || 'missing worker mesh right';
  }
  return undefined;
}

/** Check one directed edge using the source worker's existing SSH identity. */
export function runHostMaintMeshCheck(input: HostMaintMeshInput, deps: HostExecDeps = {}): HostMaintMeshResult {
  const { stateRoot, host, peer } = input;
  const actor = assertValidActor(input.actor);
  const facts = deps.facts ?? resourceFacts();
  const activeFacts = { ...facts, hosts: facts.hosts.filter(row => !row.state || row.state === 'active') };
  const workers = workerHosts({ facts: activeFacts });
  const activeHealthy = (alias: string) => activeFacts.hosts.some(row => row.host === alias && row.health === 'healthy');
  const eligibleHost = workerAlias.test(host) && workers.includes(host);
  const eligiblePeer = workerAlias.test(peer) && (workers.includes(peer) || activeHealthy(peer));
  const refusal = !eligibleHost || !eligiblePeer
    ? 'Source and peer must be eligible registered workers'
    : host === peer ? 'Source and peer must be different workers' : undefined;
  const receipt = refusal ? undefined : probeMeshEdge(host, peer, input.onSourceHost, deps);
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

/** Repair one directed worker SSH edge using only existing permissions and keys (no new keys or authorized_keys writes). */
export function runHostMaintMeshRepair(input: HostMaintMeshInput, deps: HostExecDeps = {}): HostMaintMeshRepairResult {
  const { stateRoot, host, peer } = input;
  const actor = assertValidActor(input.actor);
  const facts = deps.facts ?? resourceFacts();
  const activeFacts = { ...facts, hosts: facts.hosts.filter(row => !row.state || row.state === 'active') };
  const workers = workerHosts({ facts: activeFacts });
  const activeHealthy = (alias: string) => activeFacts.hosts.some(row => row.host === alias && row.health === 'healthy');
  const eligibleHost = workerAlias.test(host) && workers.includes(host);
  const eligiblePeer = workerAlias.test(peer) && (workers.includes(peer) || activeHealthy(peer));
  const rowOf = (alias: string) => facts.hosts.find(row => row.host === alias) ?? facts.retiredHosts?.find(row => row.host === alias);
  const isPinnedRow = (alias: string) => {
    const row = rowOf(alias);
    return !!row && ((row.state !== undefined && row.state !== 'active') || row.health !== 'healthy');
  };
  const pinned = isPinnedRow(host) || isPinnedRow(peer);
  const refusal = host === peer
    ? 'Source and peer must be different workers'
    : pinned ? 'Host is being returned or is off (pinned)'
    : !eligibleHost || !eligiblePeer ? 'Source and peer must be eligible registered workers'
    : undefined;
  if (refusal) {
    appendResOpsLedger(stateRoot, {
      actor, scriptId: 'host-maint', action: 'host-maint.mesh-repair', target: host,
      status: 'refused', reason: refusal, dryRun: false, detail: { peer, pinned },
    });
    return { action: 'mesh-repair', ok: false, repaired: false, host, peer, reason: refusal, ...(pinned ? { pinned: true } : {}) };
  }

  const initial = probeMeshEdge(host, peer, input.onSourceHost, deps);
  if (initial.status === 'ok') {
    appendResOpsLedger(stateRoot, {
      actor, scriptId: 'host-maint', action: 'host-maint.mesh-repair', target: host,
      status: 'ok', reason: 'Worker SSH mesh already healthy', dryRun: false, detail: { peer, repaired: false }, at: initial.at,
    });
    return { action: 'mesh-repair', ok: true, repaired: false, host, peer, reason: 'Worker SSH mesh already healthy', receipt: initial };
  }

  const initialMissing = classifyMissingMeshRight(initial);
  if (initialMissing) {
    const reason = `Missing right: ${initialMissing}`;
    appendResOpsLedger(stateRoot, {
      actor, scriptId: 'host-maint', action: 'host-maint.mesh-repair', target: host,
      status: 'refused', reason, dryRun: false, detail: { peer, missingRight: initialMissing, status: initial.status }, at: initial.at,
    });
    return { action: 'mesh-repair', ok: false, repaired: false, host, peer, missingRight: initialMissing, reason, receipt: initial };
  }

  const refreshHostKey = /host key verification failed|remote host identification has changed|no matching host key/iu.test(`${initial.stderr}\n${initial.reason ?? ''}`);
  // Repair only client-side known_hosts using existing keys and permissions; never write authorized_keys or create identity keys.
  const repairCmd = [
    'mkdir -p ~/.ssh && chmod 700 ~/.ssh',
    ...(refreshHostKey ? [`ssh-keygen -R '${peer}' >/dev/null 2>&1 || true`] : []),
    `(ssh-keygen -F '${peer}' >/dev/null 2>&1 || { k=$(ssh-keyscan -T 5 '${peer}' 2>/dev/null) && [ -n "$k" ] && printf '%s\\n' "$k" >> ~/.ssh/known_hosts; })`,
  ].join(' && ');

  const repairReceipt = input.onSourceHost && !deps.transport
    ? (() => {
        const out = spawnSync('sh', ['-c', repairCmd], { encoding: 'utf8', timeout: 15_000 });
        return execOnHost({ host, command: repairCmd }, {
          ...deps,
          transport: () => ({
            exitCode: typeof out.status === 'number' ? out.status : null,
            signal: out.signal ?? null,
            stdout: typeof out.stdout === 'string' ? out.stdout : '',
            stderr: typeof out.stderr === 'string' ? out.stderr : '',
            timedOut: out.signal === 'SIGTERM' || out.signal === 'SIGKILL',
            errorCode: (out.error as NodeJS.ErrnoException | undefined)?.code ?? null,
            errorMessage: out.error?.message ?? null,
          }),
        });
      })()
    : execOnHost({ host, command: repairCmd }, deps);

  const repairMissing = repairReceipt.status === 'ok' ? undefined : classifyMissingMeshRight(repairReceipt);
  if (repairMissing) {
    const reason = `Missing right: ${repairMissing}`;
    appendResOpsLedger(stateRoot, {
      actor, scriptId: 'host-maint', action: 'host-maint.mesh-repair', target: host,
      status: 'refused', reason, dryRun: false, detail: { peer, missingRight: repairMissing, status: repairReceipt.status }, at: repairReceipt.at,
    });
    return { action: 'mesh-repair', ok: false, repaired: false, host, peer, missingRight: repairMissing, reason, receipt: repairReceipt };
  }

  const after = probeMeshEdge(host, peer, input.onSourceHost, deps);
  if (after.status === 'ok') {
    const reason = 'Worker SSH mesh repaired on existing rights';
    appendResOpsLedger(stateRoot, {
      actor, scriptId: 'host-maint', action: 'host-maint.mesh-repair', target: host,
      status: 'ok', reason, dryRun: false, detail: { peer, repaired: true }, at: after.at,
    });
    return { action: 'mesh-repair', ok: true, repaired: true, host, peer, reason, receipt: after };
  }

  const afterMissing = classifyMissingMeshRight(after);
  if (afterMissing) {
    const reason = `Missing right: ${afterMissing}`;
    appendResOpsLedger(stateRoot, {
      actor, scriptId: 'host-maint', action: 'host-maint.mesh-repair', target: host,
      status: 'refused', reason, dryRun: false, detail: { peer, missingRight: afterMissing, status: after.status }, at: after.at,
    });
    return { action: 'mesh-repair', ok: false, repaired: false, host, peer, missingRight: afterMissing, reason, receipt: after };
  }

  const reason = after.reason ?? after.status;
  appendResOpsLedger(stateRoot, {
    actor, scriptId: 'host-maint', action: 'host-maint.mesh-repair', target: host,
    status: after.status === 'host-refused' ? 'refused' : 'failed',
    reason, dryRun: false, detail: { peer, status: after.status }, at: after.at,
  });
  return { action: 'mesh-repair', ok: false, repaired: false, host, peer, reason, receipt: after };
}
