import { hostname as osHostname } from 'node:os';
import type { HostExecDeps } from '../host-exec/index.js';
import { resourceFacts, type ReadOptions } from '../resource-facts/facts.js';
import type { HostRole } from '../resource-facts/types.js';
import { runHostMaintMeshCheck, runHostMaintMeshRepair, type HostMaintMeshRepairResult, type HostMaintMeshResult } from './host-maint-mesh.js';

export interface WorkerMeshPolicy {
  readonly roles: readonly HostRole[];
  readonly user: string;
  readonly port: number;
  readonly aliasPrefix: string;
  readonly identityFile: string;
}

export type MeshFile = 'authorized_keys' | 'config' | 'known_hosts';

export interface WorkerMeshExecutor {
  read(host: string, file: MeshFile): Promise<string | null>;
  /** Use an independently authenticated management channel for both key reads. */
  readKeys(host: string, policy: WorkerMeshPolicy): Promise<{ user: string; host: string }>;
  /** Resolve literal, wildcard and hashed entries as OpenSSH would, including markers. */
  knownHostEntries(contents: string, name: string): readonly string[];
  /** Validate the candidate with OpenSSH, and reject aliases already owned outside the block. */
  validateConfig(host: string, unmanaged: string, candidate: string, aliases: readonly string[]): Promise<void>;
  /** Compare and mutate under a lock. Refuse unsafe file types. Back up existing config before replacement. */
  write(host: string, file: MeshFile, expected: string | null, edit: { append: string } | { replaceWithBackup: string }): Promise<void>;
  probe(source: string, alias: string, options: readonly string[]): Promise<boolean>;
}

export interface WorkerMeshResult {
  readonly hosts: readonly string[];
  readonly changes: readonly { host: string; file: MeshFile }[];
  readonly checks: readonly { source: string; target: string; ok: boolean }[];
}

const BEGIN = '# BEGIN elanous worker mesh';
const END = '# END elanous worker mesh';
const hostname = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const publicKey = /^(ssh-(?:ed25519|rsa)|ecdsa-sha2-nistp(?:256|384|521)) ([A-Za-z0-9+/]+={0,2})(?:[ \t]+[^\r\n]*)?$/;
const batchOptions = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes'] as const;

function keyIdentity(line: string): string | undefined {
  const match = publicKey.exec(line.trim());
  return match && !/[\r\n]/.test(line) ? match.slice(1, 3).join(' ') : undefined;
}

function appendLines(contents: string | null, lines: string[]): string {
  return lines.length ? (contents && !contents.endsWith('\n') ? '\n' : '') + lines.join('\n') + '\n' : '';
}

function meshConfig(contents: string, stanzas: string[]): { unmanaged: string; candidate: string } {
  const markers = [...contents.matchAll(/^# (?:BEGIN|END) elanous worker mesh\r?$/gm)];
  const block = stanzas.length ? [BEGIN, ...stanzas, END, ''].join('\n') : '';
  if (!markers.length) {
    return { unmanaged: contents, candidate: contents + appendLines(contents, block ? [block.trimEnd()] : []) };
  }
  const [start, end] = markers;
  if (markers.length !== 2 || start[0].trimEnd() !== BEGIN || end[0].trimEnd() !== END) {
    throw new Error('Ambiguous worker mesh config ownership');
  }
  const before = contents.slice(0, start.index);
  const after = contents.slice(end.index + end[0].length).replace(/^\n/, '');
  return { unmanaged: before + after, candidate: before + block + after };
}

type Edit = Parameters<WorkerMeshExecutor['write']>[3];

/** Reconcile ledger workers through an authenticated executor. On a write failure, retry with fresh snapshots. */
export async function reconcileWorkerSshMesh(
  policy: WorkerMeshPolicy,
  executor: WorkerMeshExecutor,
  discovery?: ReadOptions,
): Promise<WorkerMeshResult> {
  if (!/^[a-z_][a-z0-9_.-]*$/i.test(policy.user) || !Number.isInteger(policy.port) ||
      policy.port < 1 || policy.port > 65535 || !/^(?:~\/|\/)[\w./-]+$/.test(policy.identityFile)) {
    throw new Error('Invalid worker mesh SSH policy');
  }
  const hosts = resourceFacts(discovery).hosts
    .filter(row => row.source === 'ledger' && !row.hq && row.health === 'healthy' &&
      (row.state === undefined || row.state === 'active') && row.roles.some(role => policy.roles.includes(role)))
    .map(row => row.host).sort();
  const alias = (host: string) => policy.aliasPrefix + host;
  if (new Set(hosts).size !== hosts.length ||
      hosts.some(host => !hostname.test(host) || !hostname.test(alias(host)))) {
    throw new Error('Invalid or duplicate worker mesh host');
  }
  const keys = new Map<string, { user: string; host: string }>();
  for (const host of hosts) {
    if (hosts.length < 2) break;
    const observed = await executor.readKeys(host, policy);
    const userKey = keyIdentity(observed.user);
    const hostKey = keyIdentity(observed.host);
    if (!userKey || !hostKey) throw new Error(`Invalid trusted SSH public key for ${host}`);
    keys.set(host, { user: userKey, host: hostKey });
  }

  // Preflight every host before changing any host. Each write still checks the snapshot.
  const pending: { host: string; file: MeshFile; expected: string | null; edit: Edit }[] = [];
  for (const host of hosts) {
    const peers = hosts.filter(peer => peer !== host);
    const authorized = await executor.read(host, 'authorized_keys');
    const trusted = await executor.read(host, 'known_hosts');
    const config = await executor.read(host, 'config');
    const existing = new Set((authorized ?? '').split('\n').map(keyIdentity));
    const addedKeys: string[] = [];
    const addedHosts: string[] = [];
    const stanzas: string[] = [];

    for (const peer of peers) {
      const { user: key, host: hostKey } = keys.get(peer)!;
      if (!existing.has(key)) {
        // An options-prefixed key can carry restrictions. A new bare entry would bypass them.
        if ((authorized ?? '').split('\n').some(line => !line.trimStart().startsWith('#') &&
          (' ' + line.trim().replace(/\s+/g, ' ') + ' ').includes(' ' + key + ' '))) {
          throw new Error(`Existing authorized key on ${host} has restrictions for ${peer}`);
        }
        addedKeys.push(`${key} elanous-worker-mesh:${peer}`);
        existing.add(key);
      }

      const name = policy.port === 22 ? peer : `[${peer}]:${policy.port}`;
      const matches = executor.knownHostEntries(trusted ?? '', name);
      if (matches.some(entry => keyIdentity(entry.trim().replace(/^\S+\s+/, '')) !== hostKey)) {
        throw new Error(`Conflicting known_hosts entry on ${host} for ${name}`);
      }
      if (!matches.length) addedHosts.push(`${name} ${hostKey}`);
      stanzas.push(`Host ${alias(peer)}\n  HostName ${peer}\n  User ${policy.user}\n  Port ${policy.port}\n  IdentityFile ${policy.identityFile}`);
    }

    const { unmanaged, candidate } = meshConfig(config ?? '', stanzas);
    if (candidate !== (config ?? '') || peers.length) {
      await executor.validateConfig(host, unmanaged, candidate, peers.map(alias));
    }
    for (const [file, expected, lines] of [
      ['authorized_keys', authorized, addedKeys], ['known_hosts', trusted, addedHosts],
    ] as const) {
      const append = appendLines(expected, lines);
      if (append) pending.push({ host, file, expected, edit: { append } });
    }
    if (candidate !== (config ?? '')) pending.push({ host, file: 'config', expected: config, edit: { replaceWithBackup: candidate } });
  }

  const changes: WorkerMeshResult['changes'][number][] = [];
  for (const { host, file, expected, edit } of pending) {
    await executor.write(host, file, expected, edit);
    changes.push({ host, file });
  }

  const checks: WorkerMeshResult['checks'][number][] = [];
  for (const source of hosts) {
    for (const target of hosts) {
      if (source !== target) checks.push({ source, target, ok: await executor.probe(source, alias(target), batchOptions) });
    }
  }
  return { hosts, changes, checks };
}

// ── YAML door to the shared mesh operation (WORKER-HOST-SSH-MESH-5-3) ─────────────────────────────────────────────────
// A policy YAML row activates the shared op by naming `<installed elanous> res mesh-check …` — no caller-specific code and no
// enablement flag. Whatever the YAML hands over is sanitized here before the op runs: known flags only, each once, filled
// values only (an unfilled `{placeholder}` is a YAML bug, never a host name), no dry-run (the check is live by definition).

/** The CLI words after the installed binary that name the shared mesh check. */
export const SHARED_MESH_COMMAND = ['res', 'mesh-check'] as const;
export const SHARED_MESH_REPAIR_COMMAND = ['res', 'mesh-repair'] as const;

export interface SharedMeshCheckRequest {
  readonly stateRoot?: string;
  readonly actor: string;
  readonly host: string;
  readonly peer: string;
}

const meshFlags = { '--state-dir': 'stateRoot', '--actor': 'actor', '--host': 'host', '--peer': 'peer' } as const;
const meshValue = /^[^\s{}-][^\s{}]*$/u;

/** True when a YAML argv (binary first) names the shared mesh check. */
export function isSharedMeshCheckArgv(argv: readonly string[] | undefined): boolean {
  return !!argv && argv.length > SHARED_MESH_COMMAND.length &&
    SHARED_MESH_COMMAND.every((word, i) => argv[i + 1] === word);
}

/** True when a YAML argv (binary first) names the shared mesh repair. */
export function isSharedMeshRepairArgv(argv: readonly string[] | undefined): boolean {
  return !!argv && argv.length > SHARED_MESH_REPAIR_COMMAND.length &&
    SHARED_MESH_REPAIR_COMMAND.every((word, i) => argv[i + 1] === word);
}

/** Sanitize the flags a YAML row passes to the shared mesh check. Throws on anything the op must not receive. */
export function sanitizeMeshCheckArgs(args: readonly string[]): SharedMeshCheckRequest {
  const out: Partial<Record<(typeof meshFlags)[keyof typeof meshFlags], string>> = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!;
    const key = Object.hasOwn(meshFlags, flag) ? meshFlags[flag as keyof typeof meshFlags] : undefined;
    if (!key) throw new Error(`Unsupported worker mesh check argument: ${flag}`);
    if (out[key] !== undefined) throw new Error(`Duplicate worker mesh check argument: ${flag}`);
    const value = args[i + 1];
    if (value === undefined || !meshValue.test(value)) throw new Error(`Invalid or unfilled value for ${flag}`);
    out[key] = value;
  }
  if (!out.actor || !out.host || !out.peer) throw new Error('Worker mesh check needs --actor, --host and --peer');
  return { actor: out.actor, host: out.host, peer: out.peer, ...(out.stateRoot ? { stateRoot: out.stateRoot } : {}) };
}

/** This machine's world host name: the HQ host identity (`hq host set` · the lease's name), else the full OS hostname. */
function meshLocalHost(): string {
  try { return (require('../../hq/hq.js') as typeof import('../../hq/hq.js')).hqLocalHostName(); }
  catch { return osHostname(); }
}

/** Run the shared mesh check (res-ops host-maint mesh-check) for sanitized YAML args. `stateRoot` is the host's own root. */
export function runSharedMeshCheck(
  args: readonly string[],
  options: { readonly stateRoot: string; readonly deps?: HostExecDeps; readonly localHost?: string },
): HostMaintMeshResult {
  const request = sanitizeMeshCheckArgs(args);
  // Probe the peer directly only when this machine is the named source worker. From any other machine the check keeps
  // running on --host over ssh, so a receipt for --host never comes from a local probe (r1 core).
  // Exact match only: a host that differs by domain alone (worker-a.lan vs worker-a) is another machine → remote run.
  const onSourceHost = request.host === (options.localHost ?? meshLocalHost());
  return runHostMaintMeshCheck({ ...request, stateRoot: request.stateRoot ?? options.stateRoot, onSourceHost }, options.deps);
}

/** Run the shared mesh repair (res-ops host-maint mesh-repair) for sanitized YAML args using only existing rights and keys. */
export function runSharedMeshRepair(
  args: readonly string[],
  options: { readonly stateRoot: string; readonly deps?: HostExecDeps; readonly localHost?: string },
): HostMaintMeshRepairResult {
  const request = sanitizeMeshCheckArgs(args);
  const onSourceHost = request.host === (options.localHost ?? meshLocalHost());
  return runHostMaintMeshRepair({ ...request, stateRoot: request.stateRoot ?? options.stateRoot, onSourceHost }, options.deps);
}
