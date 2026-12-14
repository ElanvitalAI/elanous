// WORLD-REGISTRY one-liner for OP surfaces (`eln fed snapshot` · OP pulse table) and the Nexus read API.
// Reads the lease ledger, folds the world, and says how fresh the last sweep is (a stale ledger must not read as «all well»).
// Faces: observe = the line itself names sweep age · judge = `staleSweep` (no sweep newer than WORLD_SWEEP_STALE_MIN) ·
//        heal = fail open to null (callers print «unmeasured world»); never throws into the snapshot or the pulse.
import { readResourceLedgerShared, resourceLedgerPath } from './resource-ledger.js';
import { anomaliesOf, foldWorld, summarize, summaryLine, type WorldSummary, type WorldView } from './world-registry.js';
import { hostRowOf } from './host-registry.js';
import type { WorldAnomaly, WorldHostBrains } from './world-types.js';

/** The guardian sweeps every 15 min; two missed sweeps make the world view stale. */
export const WORLD_SWEEP_STALE_MIN = 35;

export interface WorldDigest {
  readonly at: string;
  readonly summary: WorldSummary;
  readonly lastSweepAt: string | null;
  readonly sweepAgeMin: number | null;
  readonly stale: boolean;
  readonly unreachable: readonly string[];
  readonly hostBrains: WorldHostBrains;
  readonly line: string;
}

const BRAIN_TAG = 'brain:';

export function worldHostBrains(view: WorldView): WorldHostBrains {
  const rows = new Map<string, WorldView['actors'][number][]>();
  for (const actor of view.actors) {
    if ((actor.kind !== 'host' && actor.kind !== 'vm') || !actor.host) continue;
    const host = actor.host.trim().toLowerCase();
    const peers = rows.get(host) ?? [];
    peers.push(actor);
    rows.set(host, peers);
  }
  return Object.fromEntries([...rows].flatMap(([host, peers]) => {
    const preferred = peers.find(actor => actor.kind === 'host') ?? peers[0]!;
    const tags = hostRowOf(peers, preferred.host!)?.tags ?? [];
    const brains = tags.filter(tag => tag.startsWith(BRAIN_TAG)).map(tag => tag.slice(BRAIN_TAG.length));
    return brains.length ? [[host, brains] as const] : [];
  }));
}

/** Read the same registry axis for DSP without requiring a healthy sweep or a fresh digest. */
export function readWorldHostBrains(now: Date, path = resourceLedgerPath()): WorldHostBrains {
  return worldHostBrains(foldWorld(readResourceLedgerShared(path), now));
}

/** A tagged host also excludes a hand whose brain cannot be established. */
export function handBrainExclusion(hostBrains: WorldHostBrains, host?: string, family?: string): string | null {
  const key = host?.trim().toLowerCase();
  if (!key || !Object.hasOwn(hostBrains, key)) return null;
  const allowed = hostBrains[key]!;
  const brain = family?.trim().toLowerCase().replace(/^acp:/u, '');
  return brain && allowed.includes(brain) ? null
    : `${BRAIN_TAG}${brain || 'unknown'} excluded on ${key} (allowed: ${allowed.map(value => BRAIN_TAG + value).join(', ')})`;
}

/** Pure: the digest of a folded world at `now`. */
export function worldDigest(view: WorldView, now: Date): WorldDigest {
  const summary = summarize(view.actors);
  const okAts = view.sweeps.filter(s => s.ok).map(s => Date.parse(s.at)).filter(Number.isFinite);
  const last = okAts.length ? Math.max(...okAts) : null;
  const sweepAgeMin = last === null ? null : Math.max(0, Math.round((now.getTime() - last) / 60_000));
  const stale = sweepAgeMin === null || sweepAgeMin > WORLD_SWEEP_STALE_MIN;
  const unreachable = view.sweeps.filter(s => !s.ok).map(s => s.scope);
  const tail = sweepAgeMin === null ? ' · never swept (eln world sweep)' : ` · sweep ${sweepAgeMin}m ago${stale ? ' ⚠ stale' : ''}`;
  const hostBrains = worldHostBrains(view);
  const brainLine = Object.entries(hostBrains).map(([host, brains]) => `${host}=${brains.join(',')}`).join(' · ');
  const line = `${summaryLine(summary)}${tail}${unreachable.length ? ` · unreachable ${unreachable.join(',')}` : ''}${brainLine ? ` · hand brains ${brainLine}` : ''}`;
  return { at: now.toISOString(), summary, lastSweepAt: last === null ? null : new Date(last).toISOString(), sweepAgeMin, stale, unreachable, hostBrains, line };
}

/** Live: digest from the lease ledger (null when the ledger cannot be read). */
export function liveWorldDigest(now: Date = new Date(), path: string = resourceLedgerPath()): WorldDigest | null {
  try { return worldDigest(foldWorld(readResourceLedgerShared(path), now), now); } catch { return null; }
}

export interface WorldApiBody { digest: WorldDigest; actors?: WorldView['actors']; anomalies?: WorldAnomaly[] }

/** Pure: the read API body (filters by kind/state/owner/host; `anomalies` view on request). */
export function worldApiBody(view: WorldView, now: Date, q: { kind?: string | null; state?: string | null; owner?: string | null; host?: string | null; view?: 'actors' | 'anomalies' | 'summary' }): WorldApiBody {
  const digest = worldDigest(view, now);
  if (q.view === 'summary') return { digest };
  if (q.view === 'anomalies') return { digest, anomalies: anomaliesOf(view) };
  const actors = view.actors.filter(a => (!q.kind || a.kind === q.kind) && (!q.state || a.state === q.state) && (!q.owner || a.owner === q.owner) && (!q.host || a.host === q.host));
  return { digest, actors };
}
