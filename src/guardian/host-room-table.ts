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
  swap: { act_ratio: number; less_free_gb: number }; less_stops: string[]; hold_min: number; ask_after_min: number; leftover_after_h: number; probe_ms: number;
  /** 0 = ask what the finished-folder pass would remove · 1 = start that pass */ clean: 0 | 1;
  /** while clean is 0: the one host the pass starts on anyway · '' = none */ clean_host: string; list_every_min: number; list_ms: number;
  /** where folders left by finished tests are removed: '' = nowhere · one host · '*' = every local or fixed host */ test_folders_host: string; test_folders_every_min: number;
  /** max MB of run records HQ retains per fc-* folder (oversized logs are truncated to trailing content) */ records_max_mb?: number }

export function loadRoomPolicy(stateRoot?: string): RoomPolicy {
  const p = parse(withOpsValuesText('host-room.yaml', readFileSync(join(policiesDir(), 'host-room.yaml'), 'utf8'), { stateRoot })) as RoomPolicy;
  const numbers = [p.small_disk_share, p.release_ratio, p.swap?.act_ratio, p.swap?.less_free_gb, p.hold_min, p.ask_after_min, p.leftover_after_h, p.probe_ms, p.list_every_min, p.list_ms, p.test_folders_every_min, p.fseventsd_memory_gb,
    ...(p.records_max_mb !== undefined ? [p.records_max_mb] : []),
    ...(['local', 'fixed', 'spot'] as const).flatMap(k => [p.classes?.[k]?.act_gb, p.classes?.[k]?.less_gb, p.classes?.[k]?.stop_gb])];
  if (!numbers.every(n => typeof n === 'number' && Number.isFinite(n) && n > 0) || (p.clean !== 0 && p.clean !== 1) || typeof p.clean_host !== 'string' || typeof p.test_folders_host !== 'string' || !Array.isArray(p.less_stops) || !p.less_stops.every(isRoutePurpose)) throw Error('host-room.yaml: every number must be positive, clean 0 or 1, and less_stops must name work kinds');
  for (const [k, c] of Object.entries(p.classes)) if (!(c.stop_gb <= c.less_gb && c.less_gb <= c.act_gb)) throw Error(`host-room.yaml: ${k} needs stop_gb <= less_gb <= act_gb`);
  return p;
}

/** What a server's disk is measured against. `paid` says how it is billed, not what it is: a cloud server marked `billing:owned` reads as unpaid. */
export type Classed = Pick<HostFact, 'paid' | 'preemptible' | 'tags'>;
export const roomClass = (h: Classed): keyof RoomPolicy['classes'] =>
  h.preemptible ? 'spot' : h.paid || h.tags?.some(t => t.startsWith('cloud:')) ? 'fixed' : 'local';

/** Pure: the free disk in GB a host needs to take new work. A host already stopped by it starts again only `release_ratio` above, so it does not flap. */
export const stopGb = (h: Classed, p: RoomPolicy, stopped = false): number => p.classes[roomClass(h)].stop_gb * (stopped ? p.release_ratio : 1);
