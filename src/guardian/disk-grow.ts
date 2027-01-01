// A-SHORT-FIXED-DISK-GROWS: a fixed rented server that stays short after its clean-up had its turn gets one step more of disk (machine-lifecycle.yaml:
// disk_grow_step_gb up to disk_grow_max_gb, the CEO's ladder of 12-22). Growing only: nothing here buys, restarts, drains or deletes. The lifecycle graph
// that did this once also does those, and it is retired. A disk never shrinks again, so the room pass comes first and one server is grown in one pass.
// 관측 = <state>/loop-agents/heal/disk-grow.jsonl · 판단 근거 = host-room.yaml#grow_disk_host · 수복과 인계 = the next reading; the room pass asks a person.
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import type { DiskGrowth } from '../res-graphs/machine-lifecycle.js';
import { startedHere } from '../version/node-script.js';
import { growsDiskOn, loadRoomPolicy, type RoomPolicy } from './host-room-table.js';

const MIN = 60_000; // not-policy: a minute in ms
const FRESH_MIN = 15; // not-policy: three missed passes of the room check; an older reading is no reason to pay
const RETRY_MIN = 60; // not-policy: the cloud refuses a second change of the same disk for hours, so it is asked once an hour

export interface GrowRow { at: string; host: string; since: string; freeGb: number; outcome: DiskGrowth['outcome'] | 'started' | 'dearer'; volumeGb?: number | null; targetGb?: number; error?: string; price?: string }
type Room = { at?: string; unmeasured?: string[]; hosts: Record<string, { stage: string; since: string; reading?: { freeGb: number } }> };
const text = (file: string): string => { try { return readFileSync(file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw e; } };
/** The last row of each server. */
export const growRows = (root: string): Map<string, GrowRow> =>
  new Map(text(join(root, 'loop-agents/heal/disk-grow.jsonl')).split('\n').filter(Boolean).map(l => JSON.parse(l) as GrowRow).map(r => [r.host, r]));

/** Pure: the server whose disk grows now, the shortest first. A server that stopped taking work does not wait for the clean-up. */
export function growNext(room: Room | null, hosts: readonly HostFact[], p: RoomPolicy, rows: ReadonlyMap<string, GrowRow>, now: Date): { host: HostFact; since: string; freeGb: number } | null {
  if (!room?.at || +now - Date.parse(room.at) > FRESH_MIN * MIN) return null;
  const line = p.classes.fixed;
  return hosts.flatMap(host => {
    const s = room.hosts[host.host], freeGb = s?.reading?.freeGb, last = rows.get(host.host);
    if (!s || s.stage === 'ok' || freeGb === undefined || room.unmeasured?.includes(host.host) || !growsDiskOn(p, host)) return [];
    if (freeGb >= line.act_gb) return []; // short of memory, not of disk
    if (freeGb >= line.stop_gb && +now - Date.parse(s.since) < p.grow_after_min * MIN) return [];
    if (last && (last.since === s.since && ['capped', 'dearer'].includes(last.outcome) || +now - Date.parse(last.at) < RETRY_MIN * MIN)) return [];
    return [{ host, since: s.since, freeGb }];
  }).sort((a, b) => a.freeGb - b.freeGb)[0] ?? null;
}

/** Pure: what one step costs a month beside what replacing the server costs (a second one like it runs until the first is empty). A server without a
 *  known price is not grown: nobody could say which is dearer. */
export function stepPrice(addGb: number, hourlyUsd: number | undefined, p: RoomPolicy): { dearer: boolean; price: string } {
  const step = addGb * p.grow_gb_month_usd;
  if (!hourlyUsd) return { dearer: true, price: `${addGb} GB more cost $${step.toFixed(2)} a month, and the price of this server is not known` };
  const replace = hourlyUsd * p.replace_overlap_h;
  return { dearer: step > replace, price: `${addGb} GB more cost $${step.toFixed(2)} a month, replacing the server $${replace.toFixed(2)}` };
}

export async function diskGrowStep(root: string, d: { hosts: () => readonly HostFact[]; policy: RoomPolicy; now: () => Date; hourlyUsd: (h: HostFact) => number | undefined; ladder: (volumeGb: number) => number | null;
  grow: (h: HostFact, next: (volumeGb: number) => number | null) => Promise<DiskGrowth>; dry?: boolean }) {
  if (!d.policy.grow_disk_host) return { outcome: 'ok' as const, grown: null };
  const room = text(join(root, 'loop-agents/heal/room.json')), next = growNext(room ? JSON.parse(room) as Room : null, d.hosts(), d.policy, growRows(root), d.now());
  if (!next) return { outcome: 'ok' as const, grown: null };
  if (d.dry) return { outcome: 'ok' as const, grown: null, would: next.host.host, freeGb: next.freeGb, hourlyUsd: d.hourlyUsd(next.host) ?? null };
  const write = (row: Omit<GrowRow, 'at' | 'host' | 'since' | 'freeGb'>) =>
    appendFileSync(join(root, 'loop-agents/heal/disk-grow.jsonl'), JSON.stringify({ at: d.now().toISOString(), host: next.host.host, since: next.since, freeGb: next.freeGb, ...row }) + '\n');
  write({ outcome: 'started' }); // written first: a step that is cut off counts as tried
  let cost: ReturnType<typeof stepPrice> | undefined;
  const priced = (volumeGb: number): number | null => { // the cloud's own size decides the step, so its price is known only here, before anything is changed
    const target = d.ladder(volumeGb);
    if (target !== null) cost = stepPrice(target - volumeGb, d.hourlyUsd(next.host), d.policy);
    return cost?.dearer ? null : target;
  };
  const got = await d.grow(next.host, priced).catch((e: unknown): DiskGrowth => ({ outcome: 'error', volumeGb: null, error: e instanceof Error ? e.message : String(e) }));
  const r = { ...got, outcome: cost?.dearer && got.outcome === 'capped' ? 'dearer' as const : got.outcome, ...(cost ? { price: cost.price } : {}) };
  write(r);
  const { outcome: step, ...rest } = r;
  return step === 'error' ? { outcome: 'fail' as const, grown: next.host.host, ...rest, why: `${next.host.host}: ${r.error}` } : { outcome: 'ok' as const, grown: next.host.host, ...rest, step };
}

if (startedHere(import.meta)) void (async () => {
  const root = effectiveInstanceRoot(), policy = loadRoomPolicy(), dry = process.argv.includes('--dry-run');
  // The cloud's side is read only when a server is due: the fleet's code costs seconds to start.
  const facts = policy.grow_disk_host ? (await import('../kit/resource-facts/facts.js')).resourceFacts({ fresh: true, allowFallback: false }).hosts : [];
  if (!facts.length) return console.log(JSON.stringify({ outcome: 'ok', grown: null }));
  const [{ growHostDisk }, { liveDeps, loadFleet }, { diskNext }, { liveSsh }] = await Promise.all([import('../res-graphs/machine-live.js'), import('../res-graphs/spot-workers.js'), import('../res-graphs/machine-lifecycle.js'), import('../kit/host-readiness/live.js')]);
  const row = (h: HostFact) => loadFleet(liveDeps().root).workers.find(w => w.host === h.host && !w.endedAt);
  console.log(JSON.stringify(await diskGrowStep(root, { hosts: () => facts, policy, now: () => new Date(), dry, hourlyUsd: h => row(h)?.hourlyUsd, ladder: gb => diskNext(root, gb),
    grow: (h, next) => growHostDisk(h, row(h), next, undefined, script => liveSsh(h.host, script, 2 * MIN)) })));
})();
