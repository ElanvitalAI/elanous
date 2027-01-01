import policy from '../../../graphs/policies/office-fanout.yaml';
import type { PrlRun } from '../../land-graph/win-scenario-prlctl-transport.js';

export type GuestState = 'running' | 'suspended' | 'stopped' | 'unknown';
export interface GuestRow { id: string; name: string; state: GuestState; windows: boolean; ours: boolean; memoryMb: number | null; signedIn: boolean | null; can: 'ready' | 'not-yet'; why: string }
export interface GuestReport { found: boolean; edition: string | null; fits: number; guests: GuestRow[]; say: string }
type Ports = { run: PrlRun; license(): string | null; freeMb(): number | null; ours(id: string, name: string): boolean; signedIn(id: string, state: GuestState): boolean | null };

/** A sleeping virtual PC cannot be asked who is signed in. The run asks after it wakes and stops there when nobody is. */
const SIGN_IN_LATER = 'Ready for work. Sign-in is checked when it starts.';

export function readGuests(ports: Ports): GuestReport {
  const failed = (say: string, found = false, edition: string | null = null): GuestReport => ({ found, edition, fits: 0, guests: [], say });
  let list: unknown;
  try {
    const result = ports.run(['list', '-a', '-j'], 10000);
    if (result.timedOut || result.status !== 0) return failed(!result.timedOut && /ENOENT|not found/i.test(result.stderr ?? '') ? 'Parallels is not installed or its command is unavailable. Install Parallels Desktop and enable its command-line tools, then try again.' : 'Could not look at virtual PCs.');
    list = JSON.parse(result.stdout);
    if (!Array.isArray(list)) return failed('Could not look at virtual PCs.', true);
  } catch { return failed('Could not look at virtual PCs.'); }
  let license: string | null = null;
  let free: number | null = null;
  try { license = ports.license(); free = ports.freeMb(); } catch { /* Unknown is not ready. */ }
  const edition = license?.match(/^\s*edition\s*=\s*"?([^"\s]+)"?/im)?.[1]?.toLowerCase() ?? null;
  const active = /^\s*status\s*=\s*"?ACTIVE"?\s*$/im.test(license ?? '');
  const guests: GuestRow[] = [];
  for (const item of list) {
    if (!item || typeof item.uuid !== 'string' || typeof item.name !== 'string') return failed('Could not look at virtual PCs.', true, edition);
    let info: any = null;
    try {
      const r = ports.run(['list', '-i', '-j', item.uuid], 10000);
      if (!r.timedOut && r.status === 0) { const data = JSON.parse(r.stdout); if (Array.isArray(data)) info = data[0]; }
    } catch { /* Incomplete details are not ready. */ }
    const rawState = String(item.status ?? '').toLowerCase();
    const state: GuestState = rawState === 'running' || rawState === 'suspended' || rawState === 'stopped' ? rawState : 'unknown';
    const rawMemory = info?.Hardware?.memory?.size;
    const match = typeof rawMemory === 'string' ? rawMemory.match(/^(\d+)\s*mb$/i) : null;
    const memoryMb = match ? Number(match[1]) : null;
    let ours = false; let signedIn: boolean | null = null;
    try { ours = ports.ours(item.uuid, item.name); signedIn = ports.signedIn(item.uuid, state); } catch { /* Fail closed. */ }
    const windows = typeof info?.OS === 'string' && /^win(?:dows)?(?:[-\s\d]|$)/i.test(info.OS);
    guests.push({ id: item.uuid, name: item.name, state, windows, ours, memoryMb, signedIn, can: 'not-yet', why: '' });
  }
  const owned = guests.filter(g => g.ours);
  const largest = owned.length && owned.every(g => g.memoryMb !== null && g.memoryMb > 0) ? Math.max(...owned.map(g => g.memoryMb!)) : 0;
  const fits = largest && free !== null && Number.isFinite(free) ? Math.max(0, Math.min(policy.maxGuests, Math.floor((free - policy.keepFreeMb) / largest))) : 0;
  for (const g of guests) {
    g.why = !g.ours ? 'This virtual PC is not assigned to this work. Choose an assigned work virtual PC instead.'
      : !infoEdition(edition, active) ? (edition && !['pro', 'business'].includes(edition)
        ? 'This Parallels edition cannot be driven by commands. Use a Pro or Business edition.'
        : 'Cannot tell whether Parallels commands are available. Check the license and command-line tools, then try again.')
      : !g.windows ? 'Cannot confirm this is Windows. Check the virtual PC settings and try again.'
      : g.state === 'unknown' ? 'Cannot tell its state. Check the virtual PC in Parallels and try again.'
      : g.memoryMb === null || g.memoryMb <= 0 ? 'Cannot tell its memory. Check the virtual PC memory settings and try again.'
      : g.signedIn === false ? 'No one is signed in. Sign in to Windows on this virtual PC.'
      : !fits ? (free === null || !Number.isFinite(free)
        ? 'Cannot tell how much memory is free. Check memory on the Mac and try again.'
        : 'There is not enough free memory. Free memory on the Mac and try again.')
      : g.signedIn === null ? (g.state === 'running' ? 'Cannot confirm sign-in. Check the Windows session and try again.' : SIGN_IN_LATER)
      : 'Ready for work.';
    g.can = g.why === 'Ready for work.' || g.why === SIGN_IN_LATER ? 'ready' : 'not-yet';
  }
  const say = edition && !['pro', 'business'].includes(edition) ? 'This Parallels edition cannot be driven by commands.' : !active || !edition ? 'Cannot tell whether Parallels commands are available.' : !guests.length ? 'No virtual PCs were found.' : !fits ? (free === null ? 'Cannot tell how much memory is free.' : 'There is not enough free memory.') : guests.some(g => g.can === 'ready') ? 'A virtual PC is ready for work.' : 'No virtual PC is ready yet.';
  return { found: true, edition, fits, guests, say };
}
function infoEdition(edition: string | null, active: boolean): boolean { return active && (edition === 'pro' || edition === 'business'); }
