// Observation: activation, first completed rotation and launchd readback live in the instance receipt files.
// Judgment: only a healthy, completed two-hour window permits retirement.
// Recovery: failed writes or readbacks leave the cutover unverified and the next Guardian pulse retries it.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { prodInstanceRoot } from '../../instance/resolve.js';
import { execOnHost } from '../host-exec/index.js';
import { writeJsonAtomic } from '../homeostasis/ledger.js';
import { resetResourceFactsCache, resourceFacts } from '../resource-facts/index.js';
import {
  readResourceLedgerShared, resourceLedgerPath, slotLeaseRecords,
} from '../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { leasesByHost, type HostProbe } from '../../guardian-agent/hosts.js';
import {
  applyMaintWindow, MAINT_WINDOW_DURATION, verifyMaintWindow,
  type MaintWindowActivation, type MaintWindowEvidence, type MaintWindowRotation,
} from './cutover.js';
import { DEFAULT_MAINTENANCE_POLICY, maintStateOf, runMaintenanceTick, saveMaintState } from '../../guardian-agent/maintenance.js';

const pathFor = (root: string, name: string) => join(root, 'loop-agents', 'guardian', `maint-window-${name}.json`);
const read = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

export function applyMaintWindowLive(root: string, duration: string, now = new Date()) {
  const path = pathFor(root, 'activation');
  return applyMaintWindow(duration, now, activation => {
    mkdirSync(dirname(path), { recursive: true });
    return withFileLockSync(`${path}.lock`, () => {
      if (existsSync(path)) return readActivation(path);
      writeJsonAtomic(path, activation);
      return activation;
    }, { breakDeadHolder: true, maxTries: 1 });
  });
}

function readActivation(path: string): MaintWindowActivation {
  const activation = read<MaintWindowActivation>(path);
  if (activation.duration !== MAINT_WINDOW_DURATION || !Number.isFinite(Date.parse(activation.appliedAt))) {
    throw new Error('Invalid maintenance activation receipt.');
  }
  return activation;
}

export function legacyJobsFromLaunchctl(output: string): string[] {
  const [header, ...rows] = output.trimEnd().split('\n');
  if (header?.trim().split(/\s+/u).join(' ') !== 'PID Status Label') {
    throw new Error('Malformed launchctl list header.');
  }
  return rows.filter(row => row.trim()).map(row => {
    const match = /^\s*(?:-|\d+)\s+(?:-|-?\d+)\s+(\S+)\s*$/u.exec(row);
    if (!match) throw new Error('Malformed launchctl list entry.');
    return match[1]!;
  });
}

function localLaunchd(): Pick<MaintWindowEvidence, 'listLegacyJobs' | 'retireLegacyJob'> {
  const launchctl = (...args: string[]) => execFileSync('launchctl', args, { encoding: 'utf8', timeout: 5_000 });
  return {
    listLegacyJobs: () => legacyJobsFromLaunchctl(launchctl('list')),
    retireLegacyJob: label => {
      launchctl('disable', `gui/${process.getuid!()}/${label}`);
      launchctl('remove', label);
    },
  };
}

export function tickMaintWindowLive(root: string, now: Date, probes: readonly HostProbe[]): void {
  const activationPath = pathFor(root, 'activation');
  if (root !== prodInstanceRoot() || !existsSync(activationPath)) return;
  const receiptPath = pathFor(root, 'receipt');
  try {
    withFileLockSync(`${activationPath}.lock`, () => {
      const activation = readActivation(activationPath);
      const rotationPath = pathFor(root, 'rotation');
      const ledger = resourceLedgerPath();
      const events = readResourceLedgerShared(ledger);
      const world = foldWorld(events, now);
      const leases = leasesByHost(events);
      const facts = resourceFacts();
      const gateHosts = new Set(slotLeaseRecords(events).filter(slot =>
        slot.state === 'active' && (slot.kind === 'gate-slot' || slot.lane === 'gate')).map(slot => slot.host));
      const byHost = new Map(probes.map(probe => [probe.host, probe]));
      const stateByHost = new Map(world.actors.filter(actor => actor.kind === 'host' && actor.host)
        .map(actor => [actor.host!, maintStateOf(actor.meta)]));
      const eligibleFacts = facts.hosts.filter(fact => !fact.hq && !fact.paid);
      const hosts = eligibleFacts.map(fact => ({
        host: fact.host, state: stateByHost.get(fact.host) ?? maintStateOf(undefined),
        inFlight: leases[fact.host] ?? 0, onlyGateLease: gateHosts.size === 1 && gateHosts.has(fact.host),
        healthy: byHost.get(fact.host)?.reachable === true,
      }));
      const excluded = eligibleFacts.filter(fact => !byHost.get(fact.host)?.reachable || fact.health === 'reserved');
      runMaintenanceTick({
        policy: () => ({ ...DEFAULT_MAINTENANCE_POLICY, apply: true,
          hosts: Object.fromEntries(excluded.map(host => [host.host, { skip: true }])) }),
        hosts: () => hosts,
        save: (host, state, at) => {
          saveMaintState(host, state, at, ledger);
          resetResourceFactsCache();
        },
        run: (host, command) => {
          if (!byHost.get(host)?.reachable) return { ok: false, out: 'Host is unreachable.' };
          const result = execOnHost({ host, command, allowUnroutedHost: true, timeoutMs: 20_000 }, { facts });
          return { ok: result.status === 'ok', out: result.stdout || result.stderr };
        },
        digest: line => debug.log('guardian.maintenance', 'window-action', { line }),
        complete: rotation => {
          if (Date.parse(rotation.windowStart) >= Date.parse(activation.appliedAt) && !existsSync(rotationPath)) {
            writeJsonAtomic(rotationPath, rotation);
          }
        },
      }, now);
      const receipt = verifyMaintWindow(activation, { ...localLaunchd(),
        readRotation: () => read<MaintWindowRotation>(rotationPath),
      });
      writeJsonAtomic(receiptPath, receipt);
    }, { breakDeadHolder: true, maxTries: 1 });
  } catch (error) {
    debug.log('guardian.maintenance', 'cutover-unconfirmed', { error: String(error) }, { level: 'warn' });
  }
}
