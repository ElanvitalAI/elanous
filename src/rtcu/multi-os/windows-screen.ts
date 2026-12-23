import { readGuests, type GuestReport, type GuestRow } from './guests.js';
import { prlRun, type PrlRun } from '../../land-graph/win-scenario-prlctl-transport.js';
import { runnerPolicy } from '../../land-graph/win-receipt-runner-policy.js';
import { readResourceLedgerShared, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../resource-ledger/world-registry.js';
import { hostRowOf } from '../../resource-ledger/host-registry.js';
import { effectiveTags, selectFrom, tryHostTagSchema } from '../../kit/resource-facts/host-tags.js';

export type GuestSelection = { guest: GuestRow } | { reason: string };
export type WindowsScreenResult = { measured: true; width: number; height: number } | { measured: false; reason: string };
export interface WindowsScreenInput { report: GuestReport; run: PrlRun }

/** Never query a guest that is not ours, running, and known to be signed in. */
export function selectWindowsGuest(report: GuestReport): GuestSelection {
  if (!report.found) return { reason: report.say || 'Could not look at virtual PCs.' };
  const guest = report.guests.find(g => g.ours && g.windows && g.state === 'running' && g.signedIn === true);
  return guest ? { guest } : { reason: 'No signed-in Windows virtual PC is running.' };
}

/** Find only a registered, permitted VM and observe it without starting or modifying it. */
export async function measureLiveWindowsScreen(): Promise<WindowsScreenResult> {
  try {
    const axis = runnerPolicy().prl.vm_tag + ':';
    const events = readResourceLedgerShared(resourceLedgerPath());
    const view = foldWorld(events.filter(e => e.event === 'world-actor' && e.actor.mode === 'owner'
      && (e.actor.kind === 'host' || e.actor.kind === 'vm')), new Date());
    const schema = tryHostTagSchema();
    const seen = new Set<string>();
    const hosts = view.actors.flatMap(actor => {
      if ((actor.kind !== 'host' && actor.kind !== 'vm') || !actor.registered) return [];
      const name = actor.host ?? actor.id.replace(/^(?:host|vm):/u, '');
      if (!name || seen.has(name)) return [];
      const row = hostRowOf(view.actors, name);
      if (!row) return [];
      seen.add(name);
      return [{ host: row.host, tags: effectiveTags(row.tags, [], schema), state: row.state, registryHealth: row.health ?? 'ready' }];
    });
    const candidates = selectFrom(hosts, 'os:macos', schema).filter(h => h.tags.filter(t => t.startsWith(axis)).length === 1);
    let failure: WindowsScreenResult = { measured: false, reason: 'No Windows virtual PC is available to measure.' };
    for (const host of candidates) {
      const vm = host.tags.find(t => t.startsWith(axis))!.slice(axis.length);
      const run = prlRun(host.host);
      const report = readGuests({ run, license: () => null, freeMb: () => null,
        ours: (id, name) => id === vm || name === vm,
        signedIn: (id, state) => {
          if (state !== 'running') return null;
          const answer = run(['exec', id, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-Command',
            "$ErrorActionPreference='Stop'; if ((Get-CimInstance Win32_ComputerSystem).UserName) { 'signed-in' } else { 'signed-out' }"], 10000);
          return answer.timedOut || answer.status !== 0 ? null : answer.stdout.trim() === 'signed-in' ? true : answer.stdout.trim() === 'signed-out' ? false : null;
        },
      });
      const result = await measureWindowsScreen({ report, run });
      if (result.measured) return result;
      failure = result;
    }
    return failure;
  } catch { return { measured: false, reason: 'Could not look at the Windows screen.' }; }
}

/** The dimensions must come from the guest's interactive session, not the design or a preset. */
export async function measureWindowsScreen(input: WindowsScreenInput): Promise<WindowsScreenResult> {
  const selected = selectWindowsGuest(input.report);
  if ('reason' in selected) return { measured: false, reason: selected.reason };
  try {
    const result = input.run(['exec', selected.guest.id, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-Command',
      'Add-Type -AssemblyName System.Windows.Forms; $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; @{ width = $b.Width; height = $b.Height } | ConvertTo-Json -Compress'], 10000);
    if (result.timedOut || result.status !== 0) return { measured: false, reason: 'The Windows screen did not answer.' };
    const value: unknown = JSON.parse(result.stdout);
    if (!value || typeof value !== 'object') throw new Error('Invalid screen');
    const { width, height } = value as Record<string, unknown>;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || (width as number) <= 0 || (height as number) <= 0) throw new Error('Invalid screen');
    return { measured: true, width: width as number, height: height as number };
  } catch { return { measured: false, reason: 'The Windows screen could not be measured.' }; }
}
