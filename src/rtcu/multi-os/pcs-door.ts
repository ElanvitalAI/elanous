import { readGuests, type GuestReport, type GuestRow } from './guests.js';
import { carrierSh, prlRun, prlVmLock, type PrlRun, type CarrierSh } from '../../land-graph/win-scenario-prlctl-transport.js';
import { runnerPolicy } from '../../land-graph/win-receipt-runner-policy.js';
import { selectExperimentVmHost } from '../cross-os-one-mac.js';
function observeSignIn(run: PrlRun, id: string): boolean | null {
  const answer = run(['exec', id, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-Command', "if ((Get-CimInstance Win32_ComputerSystem).UserName) { 'signed-in' } else { 'signed-out' }"], 10_000);
  return answer.timedOut || answer.status !== 0 ? null : answer.stdout.trim() === 'signed-in' ? true : answer.stdout.trim() === 'signed-out' ? false : null;
}

export const WIN_PCS_PATH = '/v1/win-pcs';
export type PcsAction = 'wake' | 'sleep';
export type PcsActionResult =
  | { readonly ok: true; readonly action: PcsAction; readonly pc: GuestRow; readonly report: PcsReport }
  | { readonly ok: false; readonly reason: string; readonly report?: PcsReport };
export interface PcsReport extends Omit<GuestReport, 'guests'> { readonly guests: readonly GuestRow[] }
export interface LivePcsDoorOptions {
  readonly ledgerPath?: string;
  readonly stateRoot?: string;
  readonly connect?: (host: string) => { readonly run: PrlRun; readonly sh: CarrierSh };
  readonly guestInputs?: (host: string) => { license(): string | null; freeMb(): number | null };
  readonly ownsGuest?: (id: string, name: string, snapshot?: string) => boolean;
}
export interface PcsDoorDeps {
  readonly run: PrlRun;
  readonly sh?: CarrierSh;
  readonly license: () => string | null;
  readonly freeMb: () => number | null;
  readonly ours: (id: string, name: string) => boolean;
  readonly signedIn: (id: string, state: GuestRow['state']) => boolean | null;
  /** The lock is injectable for the synthetic scene; production uses the carrier lock below. */
  readonly lock?: (pc: GuestRow) => { readonly unlock: () => void } | { readonly reason: string };
  readonly lockDir?: string;
  readonly lockTtlSec?: number;
}

function reportOf(deps: PcsDoorDeps): PcsReport {
  const all = readGuests(deps);
  // This door is specifically the Windows door. Non-Windows guests remain invisible here,
  // rather than being presented as Windows PCs with an invented capability.
  return { ...all, guests: all.guests.filter(pc => pc.windows) };
}
function productionLock(deps: PcsDoorDeps, pc: GuestRow) {
  if (deps.lock) return deps.lock(pc);
  if (!deps.sh) return { reason: 'Could not take the PC lock.' } as const;
  const lock = prlVmLock({ vm: pc.id }, { run: deps.run, sh: deps.sh, dir: deps.lockDir ?? '.eln-prl-locks', ttlSec: deps.lockTtlSec ?? 300 });
  return 'unlock' in lock ? lock : { reason: 'Could not take the PC lock.' } as const;
}
function inaccessible(report: PcsReport, pc: GuestRow, action: PcsAction): string | undefined {
  if (!pc.ours) return 'This virtual PC belongs to you.';
  if (action === 'sleep' && pc.signedIn === true) return 'This PC is at work and will not be put to sleep.';
  if (action === 'wake' && pc.state === 'running') return 'This PC is already awake.';
  if (action === 'sleep' && pc.state !== 'running') return 'This PC is already asleep.';
  if (action === 'wake' && pc.state === 'unknown') return 'Cannot tell its state.';
  if (!report.found) return report.say || 'Could not look at virtual PCs.';
  return undefined;
}

/** The one mutating door for the Mac app and `eln win pcs`. It does not create,
 * delete, or change a VM: wake/sleep are the two explicitly bounded transitions. */
export function createLivePcsDoor(options: LivePcsDoorOptions = {}) {
  const policy = runnerPolicy().prl;
  const selected = selectExperimentVmHost({ ledgerPath: options.ledgerPath, stateRoot: options.stateRoot, selector: 'os:macos' });
  if (!selected) return createPcsDoor({ run: () => ({ status: null, stdout: '', stderr: 'No Mac carrier was found.' }), license: () => null, freeMb: () => null, ours: () => false, signedIn: () => null });
  const vm = selected.tags.find(tag => tag.startsWith(`${policy.vm_tag}:`))?.slice(policy.vm_tag.length + 1);
  if (!vm) return createPcsDoor({ run: () => ({ status: null, stdout: '', stderr: 'No virtual PC was registered.' }), license: () => null, freeMb: () => null, ours: () => false, signedIn: () => null });
  const connection = options.connect?.(selected.host) ?? { run: prlRun(selected.host), sh: carrierSh(selected.host) };
  const inputs = options.guestInputs?.(selected.host) ?? { license: () => null, freeMb: () => null };
  const owns = options.ownsGuest ?? (() => false);
  return createPcsDoor({ run: connection.run, sh: connection.sh, ...inputs,
    ours: (id, name) => (id === vm || name === vm) && owns(id, name, selected.tags.find(tag => tag.startsWith(`${policy.snapshot_tag}:`))?.slice(policy.snapshot_tag.length + 1)),
    signedIn: (id, state) => state === 'running' ? observeSignIn(connection.run, id) : null,
  });
}

export function createPcsDoor(deps: PcsDoorDeps) {
  const read = (): PcsReport => reportOf(deps);
  const act = (id: string, action: PcsAction): PcsActionResult => {
    const before = read();
    const pc = before.guests.find(row => row.id === id || row.name === id);
    if (!pc) return { ok: false, reason: 'That virtual PC was not found.', report: before };
    const refusal = inaccessible(before, pc, action);
    if (refusal) return { ok: false, reason: refusal, report: before };
    const held = productionLock(deps, pc);
    if (!('unlock' in held)) return { ok: false, reason: held.reason, report: before };
    try {
      const verb = action === 'wake' ? 'resume' : 'suspend';
      const answer = deps.run([verb, pc.id], 120_000);
      if (answer.timedOut) return { ok: false, reason: action === 'wake' ? 'The PC did not answer the wake in time.' : 'The PC did not answer the sleep in time.', report: read() };
      if (answer.status !== 0) return { ok: false, reason: action === 'wake' ? 'The PC could not be woken.' : 'The PC could not be put to sleep.', report: read() };
      const after = read();
      const changed = after.guests.find(row => row.id === pc.id || row.name === pc.name);
      if (!changed || (action === 'wake' && changed.state !== 'running') || (action === 'sleep' && changed.state === 'running')) {
        return { ok: false, reason: action === 'wake' ? 'The PC did not answer the wake in time.' : 'The PC did not confirm sleep.', report: after };
      }
      return { ok: true, action, pc: changed, report: after };
    } finally { held.unlock(); }
  };
  return { read, act };
}
