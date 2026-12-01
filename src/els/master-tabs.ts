// ELS-MASTER-TABS (대표 12-01 13:0x «Claude OP 와 OP 는 스페이스에서 제일 앞으로 보내주고 마스터 표시를 해주세요»).
// One reading of «which tab is a master tab» for the server's listing order and every view's badge:
// graphs/policies/els-master-tabs.yaml `master_seats` ([OP, CLAUDE-OP]) matched against the tab label or the pane seat.
// 세 얼굴: 관측 = `els ls` rows carry `master: true` · 인지 = masterRank (pure) · 수복 = the order is derived on every listing
// (restart · new tab · reorder cannot push a master tab back), so there is nothing to repair in the journal.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const MASTER_TABS_POLICY_FILE = join(import.meta.dir, '../../graphs/policies/els-master-tabs.yaml');

export interface MasterTabsPolicy { readonly seats: readonly string[]; readonly badge: string; readonly peerCacheSec: number }

/** No pack readable = no master tabs, no badge, no verdict cache (the listing and the doors keep working; nothing is invented). */
export const NO_MASTER_TABS: MasterTabsPolicy = { seats: [], badge: '', peerCacheSec: 0 };

const seatWord = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(v.trim()) ? v.trim().toUpperCase() : null);

/** The policy from a parsed YAML document. A malformed pack throws — no silent default in TypeScript (YAML-SYSTEM). */
export function masterTabsPolicyFrom(doc: unknown): MasterTabsPolicy {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('els-master-tabs: the pack is not a map');
  const o = doc as Record<string, unknown>;
  const seats = Array.isArray(o.master_seats) ? o.master_seats.map(seatWord) : null;
  if (!seats || seats.length === 0 || seats.some((s) => s === null)) throw new Error('els-master-tabs: master_seats must be a non-empty list of seat words');
  if (typeof o.badge !== 'string' || !o.badge.trim() || /[\u0000-\u001f\u007f]/u.test(o.badge)) throw new Error('els-master-tabs: badge must be one line of text');
  const cache = o.master_peer_cache_sec;
  if (typeof cache !== 'number' || !Number.isFinite(cache) || cache < 0 || cache > 600) throw new Error('els-master-tabs: master_peer_cache_sec must be 0..600');
  return { seats: [...new Set(seats as string[])], badge: o.badge.trim(), peerCacheSec: cache };
}

let cached: { at: number; policy: MasterTabsPolicy } | null = null;
/** The policy file, re-read at most once a minute (listings run often). Never throws. */
export function readMasterTabsPolicy(now = Date.now()): MasterTabsPolicy {
  if (cached && now - cached.at < 60_000) return cached.policy;
  let policy = NO_MASTER_TABS;
  try { policy = masterTabsPolicyFrom(parseYaml(readFileSync(MASTER_TABS_POLICY_FILE, 'utf8'))); } catch { policy = NO_MASTER_TABS; }
  cached = { at: now, policy };
  return policy;
}

/**
 * The master position of a tab (0 = first master seat), or undefined for an ordinary tab. The tab label wins over the pane
 * seat (a tab labelled CLAUDE-OP whose pane registered as OP is the CLAUDE-OP tab). A worker child is never a master.
 */
export function masterRank(input: { readonly label?: string | null; readonly seat?: string | null; readonly parentPane?: string | null },
  policy: MasterTabsPolicy = readMasterTabsPolicy()): number | undefined {
  if (input.parentPane) return undefined;
  for (const name of [input.label, input.seat]) {
    const key = typeof name === 'string' ? name.trim().toUpperCase() : '';
    if (!key) continue;
    const at = policy.seats.indexOf(key);
    if (at >= 0) return at;
  }
  return undefined;
}

/** Sort key: masters first in policy order, everything else after (stable sorts keep the rest in its own order). */
export const masterSortKey = (rank: number | undefined): number => rank ?? Number.MAX_SAFE_INTEGER;
