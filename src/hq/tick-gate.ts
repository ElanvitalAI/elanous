// HOST-SCHEDULE-INTERNAL — the HQ fence asked once per registry tick (내부 문서 `HOST-SCHEDULE-INTERNAL`).
//
// The fence used to sit on every crontab line (63 lines wrapped in `hq-fence` on 12-01). It now sits in ONE place: the
// trigger registry tick asks this gate once, and only the triggers declared `scope: hq` (the default) wait for the lease.
// So when the lease moves, the whole HQ share starts on the new holder and stops on the old one in the same tick.
//
// 세 얼굴: 관측 = `hq.fence` allowed/skipped line (hqFenceDecision) ⊕ the tick's `hq-fenced` event /
//          판단 근거 = the lease record (decideFence · rules ①③) / 수복과 인계 = none here — the arbiter promotes; a host that
//          is not the holder simply leaves the HQ share alone.
import { readFileSync } from 'node:fs';
import type { HqConfig } from '../user-config/types.js';
import type { HqTickGate } from '../loops/trigger-registry.js';

/** A host with no `hq` block (single-machine install · a test universe) has no lease to respect: the whole registry runs. */
export function hqConfigured(config: HqConfig | undefined): boolean {
  return !!config && (typeof config.arbiter === 'string' || typeof config.hostName === 'string');
}

/** Pure: the config ⊕ the fence decision → the tick's gate. The decision is only asked when HQ is configured. */
export function tickGateFrom(config: HqConfig | undefined, decide: () => { run: boolean; reason: string; holder?: string; generation?: number }): HqTickGate {
  if (!hqConfigured(config)) return { run: true, reason: 'hq-unconfigured' };
  const d = decide();
  return { run: d.run, reason: d.reason, ...(d.holder !== undefined ? { holder: d.holder } : {}), ...(d.generation !== undefined ? { generation: d.generation } : {}) };
}

/** Live gate: the same decision `hq fence --role cron` makes (role cron · its fail-open setting), once. */
export async function liveHqTickGate(): Promise<HqTickGate> {
  const { getUserConfig } = await import('../user-config/reader.js');
  const config = getUserConfig().hq;
  const { hqFenceDecision } = await import('./hq.js');
  return tickGateFrom(config, () => hqFenceDecision('cron'));
}

/** Read an explicit health sample from the tick's own universe. Unavailable or invalid samples stay unknown. */
export function readHqTickHealth(path: string, nowMs: number, freshMin: number): 'rebooting' | 'unresponsive' | 'responsive' | undefined {
  let sample;
  try {
    sample = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // Health is optional. An I/O or parse failure must leave the overload path available.
    return undefined;
  }
  if (typeof sample?.at !== 'string') return undefined;
  const ageMin = (nowMs - Date.parse(sample.at)) / 60_000; // not-policy: unit conversion
  if (!(ageMin >= 0 && ageMin < freshMin)) return undefined;
  const status: unknown = sample.status;
  if (status === 'rebooting' || status === 'unresponsive' || status === 'responsive') return status;
  return undefined;
}
