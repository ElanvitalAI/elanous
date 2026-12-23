import { loadHandWtAgePolicy } from '../reap/hand-wt-age.js';
import { validDiskFreeMb } from './capacity.js';

// Share the hand cleanup pressure line. Missing evidence cannot resolve a disk incident.
let pressureFloor: number | undefined;
export function diskPressure(p: { reachable: boolean; factsOnly?: boolean; diskFreeMb?: number | null }): boolean | null {
  if (!p.reachable || p.factsOnly || !validDiskFreeMb(p.diskFreeMb)) return null;
  pressureFloor ??= Math.max(1, loadHandWtAgePolicy().pressure.freeMbBelow);
  return p.diskFreeMb < pressureFloor;
}
