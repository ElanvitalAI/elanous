// Open drink questions projected from the existing door: oldest first, with kind, cups, place and request time.
import { parseDrinkOrder } from '../exec-requests/guest-drink.js';
import type { Device } from './device-list.js';
import type { DoorSources } from './door.js';
import type { RawAsk, RawWork } from './what-it-sees.js';

export interface OpenDrink {
  readonly key: string;
  readonly kind: string;
  readonly cups: number;
  readonly place: string;
  readonly requestedAt: number;
}

export type DrinkAskInput = RawAsk & {
  readonly place?: string;
  readonly requestedAt?: number;
  readonly created?: number;
};

export interface OpenDrinksOptions {
  /** Keys of drink questions refused or closed by the host. */
  readonly refusedKeys?: ReadonlySet<string> | readonly string[];
  /** Paired devices used to resolve the requesting place for each work item. */
  readonly devices?: readonly Pick<Device, 'name' | 'says'>[];
  /** Optional clock and maximum age (ms) to exclude stale requests from an earlier evening. */
  readonly now?: () => number;
  readonly maxAgeMs?: number;
  /** Optional read timeout (ms) when querying door sources. */
  readonly timeoutMs?: number;
}

const CUPS: Readonly<Record<string, number>> = { 한: 1, 두: 2, 세: 3, 네: 4 };
const FUTURE_SKEW_MS = 60_000; // not-policy: tolerate minor clock skew while rejecting far-future stale records

function parseDrinkParts(sentence: string): { readonly kind: string; readonly cups: number }[] | null {
  const parsed = parseDrinkOrder(sentence);
  if (!parsed) return null;
  const out: { readonly kind: string; readonly cups: number }[] = [];
  for (const part of parsed.description.split(', ')) {
    const match = /^(.+?)\s+(한|두|세|네)\s+잔$/u.exec(part.trim());
    const cups = match ? CUPS[match[2]!] : undefined;
    if (!match || !cups) return null;
    out.push({ kind: match[1]!.trim(), cups });
  }
  return out.length ? out : null;
}

function extractPlaceAndDrinks(
  ask: DrinkAskInput,
  work?: RawWork,
  devicePlace?: string,
): { readonly place: string; readonly drinks: readonly { readonly kind: string; readonly cups: number }[] } | null {
  const titleMatch = /^(.+?)\s*손님\s*:\s*(.+)$/u.exec(ask.title);
  const nameMatch = ask.name ? /^(.+?)\s*손님\s*:\s*(.+)$/u.exec(ask.name) : null;
  const place = (ask.place ?? titleMatch?.[1] ?? nameMatch?.[1] ?? devicePlace ?? ask.name ?? '').trim();
  if (!place) return null;

  const titleBody = titleMatch?.[2]?.trim();
  const candidates = [
    work?.said,
    work?.text,
    titleBody,
    titleBody?.replace(/\.\s*가\s*볼까요\??$/u, '').trim(),
    ask.title,
    ask.draft,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const drinks = parseDrinkParts(candidate);
    if (drinks) return { place, drinks };
  }
  return null;
}

function resolveRequestTime(ask: DrinkAskInput, work?: RawWork): number | null {
  for (const value of [ask.requestedAt, ask.created, work?.start]) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  }
  return null;
}

/**
 * Project open drink questions from the door's asks and work, oldest first.
 * Host-refused, completed, failed, malformed, or stale entries are excluded.
 */
export function projectOpenDrinks(
  asks: readonly DrinkAskInput[],
  work: readonly RawWork[] = [],
  options: OpenDrinksOptions = {},
): OpenDrink[] {
  const refused = options.refusedKeys instanceof Set
    ? options.refusedKeys
    : new Set(options.refusedKeys ?? []);
  const workById = new Map<string, RawWork>();
  for (const item of work) {
    if (item && typeof item.id === 'string') workById.set(item.id, item);
  }
  const placeByWork = new Map<string, string>();
  for (const device of options.devices ?? []) {
    for (const [, runId] of device.says ?? []) {
      if (runId) placeByWork.set(runId, device.name);
    }
  }
  const nowMs = options.maxAgeMs !== undefined ? (options.now ?? Date.now)() : undefined;

  const out: OpenDrink[] = [];
  for (const ask of asks) {
    if (!ask || typeof ask.key !== 'string' || !ask.key || typeof ask.title !== 'string') continue;
    if (refused.has(ask.key)) continue;

    const matchedWork = (ask.work ? workById.get(ask.work) : undefined) ?? workById.get(ask.key);
    if (matchedWork && (matchedWork.status === 'done' || matchedWork.status === 'failed' || matchedWork.at !== undefined)) {
      continue;
    }

    const requestedAt = resolveRequestTime(ask, matchedWork);
    if (requestedAt === null) continue;
    if (nowMs !== undefined && (!Number.isFinite(nowMs) || nowMs - requestedAt > options.maxAgeMs! || requestedAt > nowMs + FUTURE_SKEW_MS)) {
      continue;
    }

    const devicePlace = matchedWork ? placeByWork.get(matchedWork.id) : undefined;
    const extracted = extractPlaceAndDrinks(ask, matchedWork, devicePlace);
    if (!extracted) continue;

    for (const drink of extracted.drinks) {
      out.push({
        key: ask.key,
        kind: drink.kind,
        cups: drink.cups,
        place: extracted.place,
        requestedAt,
      });
    }
  }

  return out.sort((a, b) => a.requestedAt - b.requestedAt);
}

/** Read open drink questions from the existing door's sources, failing loudly if a source cannot be read. */
export async function openDrinksList(
  sources: Pick<DoorSources, 'asks' | 'work'>,
  options: OpenDrinksOptions = {},
): Promise<OpenDrink[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const readPromise = Promise.all([sources.asks(), sources.work(true)]);
  const timeoutPromise = options.timeoutMs !== undefined
    ? new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), options.timeoutMs); // wait-reason: bound an unread door-source request
        timer.unref?.();
      })
    : undefined;

  let asks: readonly DrinkAskInput[];
  let work: readonly RawWork[];
  try {
    [asks, work] = timeoutPromise ? await Promise.race([readPromise, timeoutPromise]) : await readPromise;
  } catch (error) {
    throw new Error('could not read open drinks', { cause: error });
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!Array.isArray(asks) || !Array.isArray(work)) {
    throw new Error('could not read open drinks: invalid door source response');
  }
  return projectOpenDrinks(asks, work, options);
}
