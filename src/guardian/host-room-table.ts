// The table of host-room.yaml and the lines read from it, apart from the loop in host-room.ts: the host check needs a line, and that loop needs
// the host check.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValuesText } from '../kit/ops-values/reader.js';
import { isRoutePurpose, ROUTE_PURPOSES } from '../kit/resource-facts/route.js';
import type { HostFact } from '../kit/resource-facts/types.js';

type Line = { act_gb: number; less_gb: number; stop_gb: number };
export interface RoomPolicy { fseventsd_memory_gb?: number; homeostasis_hq_apply?: boolean; classes: Record<'local' | 'fixed' | 'spot', Line>; small_disk_share: number; release_ratio: number;
  swap: { act_ratio: number; less_free_gb: number }; less_stops: string[]; hold_min: number; ask_after_min: number; /** a server that cleans itself is given this long before anybody is asked, unless it stopped taking work */ clean_try_min: number; /** who is told of a server that stays short: a person who may act */ tell_to: string; leftover_after_h: number; probe_ms: number;
  /** 0 = ask what the finished-folder pass would remove · 1 = start that pass */ clean: 0 | 1;
  /** while clean is 0: the one host the pass starts on anyway · '' = none */ clean_host: string; list_every_min: number; list_ms: number;
  /** where folders left by finished tests are removed: '' = nowhere · names with commas · '*' = every rented server */ test_folders_host: string; test_folders_every_min: number;
  /** machines of our own where old web builds are removed: '' = nowhere · names with commas, HQ too · there is no '*' */ old_screens_host?: string;
  /** where a finished fleet folder goes with its own debug logs: '' = nowhere · names with commas · '*' = every rented server */ ended_run_state_host?: string;
  /** where the copy of a failed body goes after a day, once HQ holds all of it: written like ended_run_state_host; HQ must answer there too (kept_work_host) */ failed_copies_host?: string;
  /** where work copies outside the body's own folder go: a child harness's inner one, a cut-off merge run's; written like ended_run_state_host; HQ must answer there too */ leftover_copies_host?: string;
  /** where HQ answers for the commits that keep finished folders: written like test_folders_host */ kept_work_host?: string; kept_work_every_min?: number;
  /** how many commits get a name at HQ in one round with one server */ kept_work_names?: number;
  /** fixed rented servers whose disk may grow by a step: '' = none · names with commas · '*' = every one */ grow_disk_host: string;
  /** how long the clean-up has its turn before a disk grows; a server that stopped taking work does not wait */ grow_after_min: number;
  /** what one GB of such a disk costs a month */ grow_gb_month_usd: number; /** how long the old and the new server run beside each other when one is replaced */ replace_overlap_h: number;
  /** HQ asks every rented server for saved work it lacks and fetches it: how often (0 = off), and the bounds of one round */ saved_work_every_min?: number; saved_work_commits?: number; saved_work_mb?: number; saved_work_sec?: number;
  /** max MB of run records HQ retains per fc-* folder (oversized logs are truncated to trailing content) */ records_max_mb?: number }

export function loadRoomPolicy(stateRoot?: string): RoomPolicy {
  const p = parse(withOpsValuesText('host-room.yaml', readFileSync(join(policiesDir(), 'host-room.yaml'), 'utf8'), { stateRoot })) as RoomPolicy;
  const numbers = [p.small_disk_share, p.release_ratio, p.swap?.act_ratio, p.swap?.less_free_gb, p.hold_min, p.ask_after_min, p.clean_try_min, p.grow_after_min, p.grow_gb_month_usd, p.replace_overlap_h, p.leftover_after_h, p.probe_ms, p.list_every_min, p.list_ms, p.test_folders_every_min, p.fseventsd_memory_gb,
    ...[p.kept_work_every_min, p.kept_work_names, p.saved_work_commits, p.saved_work_mb, p.saved_work_sec].filter(n => n !== undefined),
    ...(p.records_max_mb !== undefined ? [p.records_max_mb] : []),
    ...(['local', 'fixed', 'spot'] as const).flatMap(k => [p.classes?.[k]?.act_gb, p.classes?.[k]?.less_gb, p.classes?.[k]?.stop_gb])];
  if (!numbers.every(n => typeof n === 'number' && Number.isFinite(n) && n > 0) || (p.clean !== 0 && p.clean !== 1) || typeof p.tell_to !== 'string' || p.tell_to === '' || typeof p.clean_host !== 'string' || typeof p.grow_disk_host !== 'string' || typeof p.test_folders_host !== 'string' || !['string', 'undefined'].includes(typeof p.old_screens_host) || !['string', 'undefined'].includes(typeof p.ended_run_state_host) || !['string', 'undefined'].includes(typeof p.kept_work_host) || !['string', 'undefined'].includes(typeof p.failed_copies_host) || !Array.isArray(p.less_stops) || !p.less_stops.every(isRoutePurpose)) throw Error('host-room.yaml: every number must be positive, clean 0 or 1, and less_stops must name work kinds');
  if (p.saved_work_every_min !== undefined && !(Number.isFinite(p.saved_work_every_min) && p.saved_work_every_min >= 0)) throw Error('host-room.yaml: saved_work_every_min is a number of minutes, 0 = off');
  for (const [k, c] of Object.entries(p.classes)) if (!(c.stop_gb <= c.less_gb && c.less_gb <= c.act_gb)) throw Error(`host-room.yaml: ${k} needs stop_gb <= less_gb <= act_gb`);
  return p;
}

/** What a server's disk is measured against. `paid` says how it is billed, not what it is: a cloud server marked `billing:owned` reads as unpaid. */
export type Classed = Pick<HostFact, 'paid' | 'preemptible' | 'tags'>;
export const roomClass = (h: Classed): keyof RoomPolicy['classes'] =>
  h.preemptible ? 'spot' : h.paid || h.tags?.some(t => t.startsWith('cloud:')) ? 'fixed' : 'local';

/** Is this server one of the names in a comma list of the policy? */
export const namedIn = (list: string, host: string): boolean => list.split(',').some(h => h.trim() !== '' && h.trim() === host);

/** Folders of finished tests are removed on this server. `*` is the rented servers only: a machine of our own may be somebody's, so it goes by its name
 *  or not at all, and HQ never. */
export const testFoldersGoOn = (p: RoomPolicy, h: Classed & Pick<HostFact, 'host' | 'hq'>): boolean =>
  listed(p.test_folders_host, h);
/** Old web builds go on this machine of our own: by its name only, HQ too. Rented servers have it in their test-folder pass. */
export const oldScreensGoOn = (p: RoomPolicy, h: Classed & Pick<HostFact, 'host' | 'state'>): boolean =>
  h.state === 'active' && roomClass(h) === 'local' && namedIn(p.old_screens_host ?? '', h.host);
export const keptWorkOn = (p: RoomPolicy, h: Classed & Pick<HostFact, 'host' | 'hq'>): boolean => listed(p.kept_work_host ?? '', h);
const listed = (names: string, h: Classed & Pick<HostFact, 'host' | 'hq'>): boolean =>
  !h.hq && (namedIn(names, h.host) || (namedIn(names, '*') && roomClass(h) !== 'local'));

/** A server we rent and that takes work. A machine of our own is none, whatever its billing says or a switch names, and a headquarters in the cloud is
 *  none either: it carries no work role. */
export const rentedWorker = (h: Classed & Pick<HostFact, 'hq' | 'roles'>): boolean =>
  !h.hq && h.roles.length > 0 && !h.tags?.includes('billing:owned') && roomClass(h) !== 'local';

/** A fixed rented server that is in service, by name or by `*`. A disk never shrinks again, so a spot's is not grown. */
export const growsDiskOn = (p: RoomPolicy, h: Classed & Pick<HostFact, 'host' | 'hq' | 'roles' | 'state'>): boolean =>
  h.state === 'active' && rentedWorker(h) && roomClass(h) === 'fixed' && [h.host, '*'].some(name => namedIn(p.grow_disk_host, name));

/** Every rented server is asked for the saved work HQ lacks, also one that takes no work now: it may still hold some. A machine of our own is not. */
export const savedWorkOn = (h: Classed & Pick<HostFact, 'hq'>): boolean => !h.hq && !h.tags?.includes('billing:owned') && roomClass(h) !== 'local';

/** Rented servers only, by name or by `*`: a machine of our own never, also when somebody writes its name. */
export const endedRunStateOn = (p: RoomPolicy, h: Classed & Pick<HostFact, 'host' | 'hq' | 'roles'>): boolean =>
  rentedWorker(h) && [h.host, '*'].some(name => namedIn(p.ended_run_state_host ?? '', name));

/** The same servers. Where HQ does not answer, no copy could ever go: such a server is not told. */
export const failedCopiesOn = (p: RoomPolicy, h: Classed & Pick<HostFact, 'host' | 'hq' | 'roles'>): boolean =>
  rentedWorker(h) && keptWorkOn(p, h) && [h.host, '*'].some(name => namedIn(p.failed_copies_host ?? '', name));
export const leftoverCopiesOn = (p: RoomPolicy, h: Classed & Pick<HostFact, 'host' | 'hq' | 'roles'>): boolean =>
  rentedWorker(h) && keptWorkOn(p, h) && [h.host, '*'].some(name => namedIn(p.leftover_copies_host ?? '', name));

/** Pure: the free disk in GB a host needs to take new work. A host already stopped by it starts again only `release_ratio` above, so it does not flap. */
export const stopGb = (h: Classed, p: RoomPolicy, stopped = false): number => p.classes[roomClass(h)].stop_gb * (stopped ? p.release_ratio : 1);
