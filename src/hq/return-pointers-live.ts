import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parseDocument } from 'yaml';
import { federation } from '../els/federation-client.js';
import { deriveHostsFromFederation, elsHostsPath, loadHostRegistry } from '../els/hosts.js';
import { parseWorkspaceConfig } from '../els/workspace-config.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { transferCodexCredentialOwner } from '../nexus/config/secrets/cred-owner.js';
import { parseHqDeclaration } from './declaration.js';
import { applyHqReturn, verifyHqReturn } from './return-pointers.js';
import { boardSpaceOf, liveHandsSpace, type HandsSpace } from '../els/seat-status.js';
import { parseAddress } from '../els/address.js';
import type { HostRegistry } from '../els/hosts.js';
import type { ElsResult } from '../els/core.js';

type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a configuration object');
  return value as JsonObject;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing setting');
  return value;
}

const read = (path: string) => readFileSync(path, 'utf8');
const json = (path: string) => object(JSON.parse(read(path)));

function replace(path: string, original: string, next: string, assertLease: () => void): void {
  if (original === next) return;
  withFileLockSync(`${path}.lock`, () => {
    assertLease();
    if (read(path) !== original) throw new Error('Configuration changed during return');
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, next, { flag: 'wx', mode: statSync(path).mode & 0o777 });
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  });
}

function firstParent(config: JsonObject): JsonObject {
  const parents = object(config.taskAgent).parentHost;
  if (!Array.isArray(parents)) throw new Error('Expected taskAgent.parentHost array');
  return object(parents[0]);
}

export async function runHqReturnPointers(input: {
  configDir: string;
  stateRoot: string;
  remoteConfig: string;
  previous: string;
  peers: readonly string[];
  handSpace: string;
  apply: boolean;
  leaseHeld: () => boolean;
  readLeaseHolder: () => string;
  hands?: HandsSpace;
  list?: (registry: HostRegistry) => Promise<ElsResult>;
}) {
  const federationPath = join(input.configDir, 'federation.yaml');
  const localPath = join(input.configDir, 'config.json');
  const hostsPath = elsHostsPath(input.stateRoot);
  const readHolder = input.readLeaseHolder;
  const holder = readHolder();
  const expected = { ...input, holder };
  const assertLease = () => {
    if (!input.leaseHeld() || readHolder() !== holder) throw new Error('HQ lease changed or is not held here');
  };
  const loadRegistry = () => {
    read(hostsPath); // The normal registry treats a missing file as an empty list.
    const registry = loadHostRegistry(hostsPath);
    if (registry.problem || registry.rejected.length) throw new Error('Invalid ELS registry');
    return registry;
  };
  const observe = async () => {
    let tabs: { host: string; space: string; address: string }[] | undefined;
    try {
      const registry = loadRegistry();
      const listing = await (input.list?.(registry) ?? federation(registry, input.stateRoot).list());
      if (listing.exitCode === 0 && readHolder() === holder) {
        const hands = input.hands ?? liveHandsSpace();
        const panes = JSON.parse(listing.message).panes as JsonObject[];
        tabs = panes.flatMap(pane => {
          const address = typeof pane.address === 'string' ? parseAddress(pane.address) : undefined;
          return address && pane.reach === 'up' && typeof pane.seat === 'string' && hands?.isHand(pane.seat)
            ? [{ host: address.host, space: boardSpaceOf(pane, hands), address: pane.address as string }] : [];
        });
      }
    } catch { /* verify records the unavailable read */ }
    return {
      readAuthority: () => text(parseHqDeclaration(read(federationPath), null).authority),
      readOwner: () => text(object(json(localPath).llm).codexTokenOwnerHost),
      readRegistry: () => loadRegistry().hosts.map(host => host.name),
      readRemoteParent: () => text(firstParent(json(input.remoteConfig)).host),
      readHandTabs: () => {
        if (!tabs) throw new Error('ELS listing unavailable');
        return tabs;
      },
    };
  };
  if (!input.apply) return verifyHqReturn(expected, await observe());

  return applyHqReturn(expected, observe, async () => {
    assertLease();
    if (holder === input.previous || !input.peers.length || input.peers.some(peer => peer === holder || peer === input.previous)) {
      throw new Error('Conflicting HQ and peer selection');
    }
    const federationText = read(federationPath);
    const parsed = parseWorkspaceConfig(federationText, federationPath);
    if (!parsed.config || parsed.errors.length || !Object.hasOwn(parsed.config.hosts, holder)) throw new Error('Invalid HQ federation: ' + parsed.errors.join(','));
    const doc = parseDocument(federationText);
    const authority = text(doc.getIn(['hq', 'authorityLocation']));
    const local = json(localPath);
    const owner = text(object(local.llm).codexTokenOwnerHost);
    const remoteText = read(input.remoteConfig);
    const remote = object(JSON.parse(remoteText));
    const parent = firstParent(remote);
    const previousParent = text(parent.host);
    if ([authority, owner, previousParent].some(host => host !== holder && host !== input.previous)) {
      throw new Error('A pointer targets an unexpected host');
    }

    const registryText = read(hostsPath);
    const existing = loadRegistry();
    const domain = local.hq === undefined ? undefined : object(local.hq).tailnetDomain;
    const derived = deriveHostsFromFederation(parsed.config, holder, { existing, tailnetDomain: typeof domain === 'string' ? domain : undefined });
    const hosts = existing.hosts.filter(host => host.name !== input.previous);
    for (const peer of input.peers) {
      const host = derived.hosts.find(entry => entry.name === peer);
      if (!host) throw new Error('A required ELS peer cannot be derived from federation');
      if (!hosts.some(entry => entry.name === peer)) hosts.push(host);
    }

    if (authority !== holder) {
      doc.setIn(['hq', 'authorityLocation'], holder);
      replace(federationPath, federationText, String(doc), assertLease);
    }
    if (owner !== holder) await transferCodexCredentialOwner({
      configPath: localPath, newOwner: holder, expectedOwner: owner,
      hqLeaseHeld: () => { assertLease(); return true; },
    });
    if (JSON.stringify(hosts) !== JSON.stringify(existing.hosts)) {
      replace(hostsPath, registryText, JSON.stringify({ hosts }, null, 2) + '\n', assertLease);
    }
    if (previousParent !== holder) {
      parent.host = holder;
      replace(input.remoteConfig, remoteText, JSON.stringify(remote, null, 2) + '\n', assertLease);
    }
  });
}

export interface ReturnDevices extends Pick<Parameters<typeof runHqReturnPointers>[0],
  'configDir' | 'stateRoot' | 'leaseHeld' | 'hands' | 'list'> {
  readLease(): { record: import('./lease.js').LeaseRecord | null; expired: boolean | null };
  recent(): import('./transfer-events.contract.js').HqTransferEvent[];
}

export async function runHqReturnCommand(
  opts: { previous?: string; peer?: string[]; handSpace?: string; remoteConfig?: string; apply?: boolean },
  devices: ReturnDevices,
) {
  const { record, expired } = devices.readLease();
  if (!record || expired || !record.renewedAt) throw new Error('HQ lease is unavailable');
  const { holder, generation } = record;
  let previous = opts.previous;
  if (previous === undefined) {
    const moves = devices.recent().filter(move => move.generation === generation);
    const move = moves[0];
    if (moves.length !== 1 || !move || move.to !== holder || move.direction !== 'handback') {
      return { ok: false, lines: ['No unique handback for the current HQ lease'] };
    }
    previous = text(move.from);
  }
  let peers = opts.peer;
  if (!peers) {
    const path = join(devices.configDir, 'federation.yaml');
    const hosts = parseWorkspaceConfig(read(path), path).config?.hosts;
    if (!hosts) throw new Error('Invalid HQ federation');
    peers = Object.keys(hosts).filter(name => name !== holder && name !== previous);
  }
  const hands = devices.hands ?? liveHandsSpace();
  const mountedPath = opts.remoteConfig ?? object(json(join(devices.configDir, 'config.json')).hq ?? {}).remoteConfig;
  if (typeof mountedPath !== 'string' || (opts.remoteConfig === undefined && !isAbsolute(mountedPath))) {
    return { ok: false, lines: ['Declare an absolute mounted config path in config.json hq.remoteConfig'] };
  }
  return runHqReturnPointers({
    ...devices, hands, previous, apply: opts.apply === true,
    peers, remoteConfig: mountedPath,
    handSpace: opts.handSpace ?? text(hands?.home),
    readLeaseHolder: () => {
      const current = devices.readLease();
      if (current.expired || !current.record?.renewedAt || current.record.holder !== holder || current.record.generation !== generation) {
        throw new Error('HQ lease changed');
      }
      return current.record.holder;
    },
  });
}
