import { WORK_DIRS } from './resource-facts/capacity.js';
/** Portable probe of the filesystem containing the remote user's home directory. */
export const HOME_DISK_DF = 'df -Pk "$HOME"';
export interface HomeDisk { freeGb: number; totalGb: number }
export function homeDisk(output: string): HomeDisk | null {
  const row = output.trim().split(/\r?\n/).at(-1)?.trim().split(/\s+/);
  if (!row || row.length < 6 || !/^\d+$/.test(row[1]!) || !/^\d+$/.test(row[3]!)) return null;
  const totalGb = Number(row[1]) / 1048576, freeGb = Number(row[3]) / 1048576;
  return Number.isFinite(totalGb) && totalGb > 0 && Number.isFinite(freeGb) && freeGb >= 0 && freeGb <= totalGb ? { freeGb, totalGb } : null;
}

/** The home disk and, where work runs on a disk of its own, that one too. `work: null` = the work folder is there and could not be read. */
export interface HostDisks extends HomeDisk { work?: HomeDisk | null }
/** One question to the host for both. The work folder is only named once it exists (or is a link, also a broken one). */
export const HOST_DISKS_DF = `${HOME_DISK_DF} && { d="$HOME${WORK_DIRS[1]}"; if [ -e "$d" ] || [ -L "$d" ]; then echo; df -Pk "$d" 2>/dev/null || echo unread; fi; }`;
export function hostDisks(output: string): HostDisks | null {
  const [homeText = '', ...workText] = output.trim().split(/\r?\n\r?\n/), home = homeDisk(homeText);
  if (!home || !workText.length) return home;
  const mount = (text: string) => text.trim().split(/\r?\n/).at(-1)!.trim().split(/\s+/).slice(5).join(' ');
  return mount(homeText) === mount(workText.join('\n')) ? home : { ...home, work: homeDisk(workText.join('\n')) };
}
