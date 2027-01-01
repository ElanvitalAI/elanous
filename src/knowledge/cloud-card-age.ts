import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_CLOUD_CARD_CONTENT_DIR = fileURLToPath(new URL('../../packs/cloud-expansion/content/', import.meta.url));
export const DEFAULT_CLOUD_CARD_AGE_POLICY = fileURLToPath(new URL('../../packs/cloud-expansion/cloud-card-age-policy.json', import.meta.url));

export interface CloudCardAgePolicy {
  readonly maxAgeDays: number;
}

export interface CloudCardAge {
  readonly id: string;
  readonly title: string;
  readonly link: string;
  readonly readOn: string;
  readonly ageDays: number | null;
  readonly text: string;
}

type Source = { url?: unknown; read?: unknown };
type Card = { id?: unknown; title?: unknown; source?: unknown; sources?: unknown };

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('cloud card must be an object');
  return value as Record<string, unknown>;
}

function readJson(path: string, label: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (error) {
    throw new Error(`could not read ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function readCloudCardAgePolicy(policyPath = DEFAULT_CLOUD_CARD_AGE_POLICY): CloudCardAgePolicy {
  const value = readJson(policyPath, 'cloud card age policy');
  const policy = object(value);
  if (typeof policy.maxAgeDays !== 'number' || !Number.isFinite(policy.maxAgeDays) || policy.maxAgeDays < 0) {
    throw new Error('cloud card age policy maxAgeDays must be a finite non-negative number');
  }
  return { maxAgeDays: policy.maxAgeDays };
}

function sourcesOf(card: Card): Source[] {
  if (!Array.isArray(card.sources)) return [];
  return card.sources.map(source => object(source) as Source);
}

function linkOf(card: Card, sources: readonly Source[]): string {
  const link = typeof card.source === 'string' ? card.source : sources.find(source => typeof source.url === 'string')?.url;
  if (typeof link !== 'string' || link.length === 0) throw new Error(`cloud card ${String(card.id ?? 'unknown')} has no source link`);
  return link;
}

function oldestRead(sources: readonly Source[]): number | undefined {
  const dates = sources.map(source => typeof source.read === 'string' ? Date.parse(source.read) : Number.NaN);
  return dates.length === 0 || dates.some(date => !Number.isFinite(date)) ? undefined : Math.min(...dates);
}

/** The oldest source date, or unknown if any source lacks a usable time. */
export function cloudCardReadOn(card: { sources?: unknown }): string {
  const oldest = oldestRead(sourcesOf(card));
  return oldest === undefined ? 'unknown' : new Date(oldest).toISOString().slice(0, 10);
}

function displayAge(ageDays: number | null): string {
  return ageDays === null ? 'unknown' : `${Number(ageDays.toFixed(1))} days`;
}

/** Read local cloud cards only; source pages are never fetched here. */
export function listCloudCardsOlderThanAgeLimit(options: {
  readonly contentDir?: string;
  readonly policyPath?: string;
  readonly now?: number;
} = {}): CloudCardAge[] {
  const policy = readCloudCardAgePolicy(options.policyPath);
  const now = options.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error('cloud card age now must be finite');
  const maxAgeMs = policy.maxAgeDays * DAY_MS;
  const cards: CloudCardAge[] = [];

  for (const file of readdirSync(options.contentDir ?? DEFAULT_CLOUD_CARD_CONTENT_DIR).filter(name => name.endsWith('.json')).sort()) {
    const cardPath = join(options.contentDir ?? DEFAULT_CLOUD_CARD_CONTENT_DIR, file);
    const card = object(readJson(cardPath, `cloud card ${file}`)) as Card;
    const sources = sourcesOf(card);
    const oldest = oldestRead(sources);
    const ageMs = oldest === undefined ? undefined : now - oldest;
    if (oldest !== undefined && ageMs! <= maxAgeMs) continue;
    const ageDays = ageMs === undefined ? null : Math.max(0, ageMs / DAY_MS);
    const readOn = oldest === undefined ? 'unknown' : new Date(oldest).toISOString().slice(0, 10);
    const title = typeof card.title === 'string' ? card.title : String(card.id ?? file.replace(/\.json$/u, ''));
    const link = linkOf(card, sources);
    cards.push({
      id: typeof card.id === 'string' ? card.id : file.replace(/\.json$/u, ''),
      title,
      link,
      readOn,
      ageDays,
      text: `${title}\n${link}\nread on ${readOn}\nsource age: ${displayAge(ageDays)}`,
    });
  }

  return cards.sort((a, b) => {
    if (a.ageDays === null) return b.ageDays === null ? a.id.localeCompare(b.id) : -1;
    if (b.ageDays === null) return 1;
    return b.ageDays - a.ageDays;
  });
}
