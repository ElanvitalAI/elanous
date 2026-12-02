// GET /v1/ops/seats?date=YYYY-MM-DD — one row per seat: latest channel line, PRs landed that day, red items, open decisions.
// A source that could not be read is null, never 0 («못 읽음» ≠ «없음»). Contract: 내부 문서 `DESIGN-ops3-seat-board-and-public-demo-2026-10-02` §1.
import { resolve } from 'node:path';
import { debug, redactSecretText } from '../../debug/log.js';
import { parseOwner, type ChecklistItem } from '../../release-loop/checklist.js';
import { canonicalSeatId } from '../../msg/msg-store.js';
import {
  createBusInvalidatedObjectCache,
  defaultObjectCachePolicyPath,
  loadObjectCachePolicy,
  type CacheInvalidationTarget,
  type ObjectCacheBusEvent,
  type ObjectCacheKpi,
  type ObjectCachePolicy,
} from '../../kit/object-cache/index.js';
import { listSubSeatCharters, type SubSeatCharter } from './sub-seat-charters.js';

export const SEATS = [
  { seat: 'OP', role: 'COO' }, { seat: 'TC', role: 'CTO' }, { seat: 'MK', role: 'CMO' }, { seat: 'UX', role: 'CXO' },
] as const;
export const SEATS_CACHE_MS = 60_000;

export interface ChannelComment { body: string; createdAt: string; url?: string }
export type ChannelSource = 'ledger' | 'github' | 'unreadable' | 'unknown';
export type ChannelResult = ChannelComment[] | {
  comments: ChannelComment[];
  source: 'ledger' | 'github';
  seatSources?: Partial<Record<(typeof SEATS)[number]['seat'], ChannelSource>>;
} | null;
export interface MergedPr { number: number; title: string; body: string; mergedAt: string }
export interface SeatsSources {
  /** Coordination-channel comments created on `date` (KST) or later; null when unreadable. */
  channel(date: string): Promise<ChannelResult>;
  /** PRs merged on `date` (KST); null when unreadable. */
  merged(date: string): Promise<MergedPr[] | null>;
  /** Checklist items of the version being worked on (counts, red) and of every version known (id → owner). */
  checklist(): { current: ChecklistItem[]; all: ChecklistItem[] } | null;
  /** `raisedBy.agent` of every open decision. */
  openDecisionRaisers(): string[] | null;
  charters?(): SubSeatCharter[] | null;
}

export interface SeatRow {
  seat: string; role: string;
  channelSource: ChannelSource;
  now: { text: string; at: string } | null;
  landed: Array<{ pr: number; title: string; at: string; checklistId: string | null }> | null;
  blocked: Array<{ id: string; title: string; status: 'red' }> | null;
  pendingDecisions: number | null;
  checklist: { green: number; yellow: number; red: number; done: number } | null;
  subSeats: Array<{ id: string; title: string; open: number | null; landed: number | null; blocked: Array<{ id: string; title: string }> | null }> | null;
}

function seatOf(value: string | undefined): string | null {
  if (!value) return null;
  try { return canonicalSeatId(value.includes('/') ? parseOwner(value).seat : value); } catch { return null; }
}

const clip = (text: string, max: number) => redactSecretText(text).slice(0, max);

/** First checklist id that appears as a whole word in the title, else in the body. */
function checklistIdOf(pr: MergedPr, ids: string[]): string | null {
  for (const text of [pr.title, pr.body]) {
    const found = ids.map((id) => ({ id, at: text.search(new RegExp(`(?<![A-Za-z0-9])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`)) }))
      .filter((hit) => hit.at >= 0).sort((a, b) => a.at - b.at || b.id.length - a.id.length);
    if (found.length) return found[0]!.id;
  }
  return null;
}

export async function buildSeatsBoard(date: string, sources: SeatsSources): Promise<{ date: string; seats: SeatRow[] }> {
  const [channelResult, merged] = await Promise.all([
    sources.channel(date).catch(() => null), sources.merged(date).catch(() => null),
  ]);
  const channel = Array.isArray(channelResult) ? channelResult : channelResult?.comments ?? null;
  const channelSource: ChannelSource = channelResult === null ? 'unreadable' : 'unknown';
  let checklist: ReturnType<SeatsSources['checklist']> = null;
  try { checklist = sources.checklist(); } catch { checklist = null; }
  let raisers: string[] | null = null;
  try { raisers = sources.openDecisionRaisers(); } catch { raisers = null; }
  let charters: SubSeatCharter[] | null = null;
  try {
    if (sources.charters) charters = sources.charters();
    else {
      let unreadable = false;
      const listed = listSubSeatCharters(undefined, () => { unreadable = true; });
      charters = unreadable ? null : listed;
    }
  } catch { charters = null; }

  const owners = new Map<string, string>();
  for (const item of checklist?.all ?? []) { const seat = seatOf(item.owner); if (seat) owners.set(item.id, seat); }
  const ids = [...owners.keys()];
  const landedBySeat = new Map<string, NonNullable<SeatRow['landed']>>();
  const landedBySub = new Map<string, number>();
  const subOwner = (owner: string | undefined, charter: SubSeatCharter): boolean => {
    if (!owner) return false;
    try { const parsed = parseOwner(owner); return owner === charter.id && parsed.seat === charter.seat && parsed.sub === charter.sub; }
    catch { return false; }
  };
  const subOwners = new Map(checklist?.all.flatMap((item) => {
    const charter = charters?.find((candidate) => subOwner(item.owner, candidate));
    return charter ? [[item.id, charter.id] as const] : [];
  }) ?? []);
  for (const pr of merged ?? []) {
    const id = checklistIdOf(pr, ids);
    const seat = id ? owners.get(id) : undefined;
    if (!seat) continue; // ⛔ not by commit author — every seat lands through the same account.
    landedBySeat.set(seat, [...(landedBySeat.get(seat) ?? []), { pr: pr.number, title: clip(pr.title, 80), at: pr.mergedAt, checklistId: id }]);
    const sub = id ? subOwners.get(id) : undefined;
    if (sub) landedBySub.set(sub, (landedBySub.get(sub) ?? 0) + 1);
  }

  const seats = SEATS.map(({ seat, role }): SeatRow => {
    const latest = channel?.filter((c) => c.body.trimStart().startsWith(`**[${seat}]**`)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const mine = checklist?.current.filter((item) => seatOf(item.owner) === seat);
    return {
      seat, role, channelSource: channelResult && !Array.isArray(channelResult)
        ? channelResult.seatSources?.[seat] ?? channelSource : channelSource,
      now: latest ? { text: clip(latest.body.trimStart().split('\n')[0]!, 120), at: latest.createdAt } : null,
      landed: merged === null || checklist === null ? null : (landedBySeat.get(seat) ?? []).sort((a, b) => a.at.localeCompare(b.at)),
      blocked: mine ? mine.filter((item) => item.status === 'red').map((item) => ({ id: item.id, title: clip(item.title, 80), status: 'red' as const })) : null,
      pendingDecisions: raisers === null ? null : raisers.filter((agent) => seatOf(agent) === seat).length,
      checklist: mine ? {
        green: mine.filter((i) => i.status === 'green').length, yellow: mine.filter((i) => i.status === 'yellow').length,
        red: mine.filter((i) => i.status === 'red').length, done: mine.filter((i) => i.status === 'done').length,
      } : null,
      subSeats: charters?.filter((charter) => charter.seat === seat).map((charter) => {
        const items = checklist?.current.filter((item) => subOwner(item.owner, charter));
        return {
          id: charter.id, title: clip(charter.title, 80),
          open: items ? items.filter((item) => item.status !== 'done').length : null,
          landed: merged !== null && checklist !== null ? landedBySub.get(charter.id) ?? 0 : null,
          blocked: items ? items.filter((item) => item.status === 'red').map((item) => ({ id: item.id, title: clip(item.title, 80) })) : null,
        };
      }) ?? null,
    };
  });
  debug.log('ops.seats', 'built', {
    date, channel: channel === null ? 'unreadable' : channel.length, merged: merged === null ? 'unreadable' : merged.length,
    checklist: checklist !== null, decisions: raisers !== null,
  });
  return { date, seats };
}

/** KST calendar day → [start, end) in UTC ISO. */
export function kstDayRange(date: string): { start: string; end: string } {
  const start = new Date(`${date}T00:00:00+09:00`);
  return { start: start.toISOString(), end: new Date(start.getTime() + 86_400_000).toISOString() };
}

export function todayKst(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(now);
}

export type SeatsCache = ((date: string) => Promise<{ date: string; seats: SeatRow[] }>) & {
  onBusEvent: (event: ObjectCacheBusEvent) => readonly string[];
  kpi: () => ObjectCacheKpi;
  reset: () => void;
};

const SEATS_INVALIDATING_EVENTS = [
  'board.updated',
  'cell.updated',
  'cell.claimed',
  'cell.released',
  'cell.done',
  'pr.opened',
  'pr.updated',
  'pr.merged',
  'pr.closed',
] as const;

function seatsInvalidationPolicy(ttlMs: number): ObjectCachePolicy {
  let base: ObjectCachePolicy;
  try {
    base = loadObjectCachePolicy(defaultObjectCachePolicyPath(resolve(import.meta.dir, '../../..')));
  } catch {
    base = {
      version: 1,
      defaultTtlMs: ttlMs,
      objectKinds: ['board', 'cell', 'pr-list', 'pr', 'fed-snapshot', 'kpi', 'resource-ledger'],
      invalidationRules: {
        'board.updated': [{ kind: 'board', id: '$objectId' }],
      },
    };
  }
  const boardWildcard: CacheInvalidationTarget = { kind: 'board', id: '*' };
  const rules: Record<string, readonly CacheInvalidationTarget[]> = { ...base.invalidationRules };
  for (const eventKind of SEATS_INVALIDATING_EVENTS) {
    const existing = rules[eventKind] ?? [];
    rules[eventKind] = existing.some((t) => t.kind === 'board' && t.id === '*')
      ? existing
      : [...existing, boardWildcard];
  }
  return { ...base, defaultTtlMs: ttlMs, invalidationRules: rules };
}

/** One snapshot per date backed by shared bus-invalidated object cache (60 s safety TTL · concurrent share · bus write invalidation). */
export function createSeatsCache(sources: SeatsSources, now: () => number = Date.now, ttlMs = SEATS_CACHE_MS): SeatsCache {
  const cache = createBusInvalidatedObjectCache({ policy: seatsInvalidationPolicy(ttlMs), now });
  const get = (date: string) => cache.getOrLoad('board', date, () => buildSeatsBoard(date, sources), { ttlMs });
  return Object.assign(get, { onBusEvent: cache.onBusEvent, kpi: cache.kpi, reset: cache.reset });
}
