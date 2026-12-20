import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { eq, lt, valid } from 'semver';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { getUserConfig } from '../../user-config/reader.js';
import { COMPUTE_GRANT_POLICY_PATH } from './policy.js';
import type { DesktopReport, DesktopSeen } from './store.js';

type Latest = Partial<Record<DesktopReport['platform'], string>>;
export type FeedFetch = (url: URL, init: RequestInit) => Promise<Response>;

export function desktopReport(request: Request): DesktopReport | null {
  const match = /^v=([^; ]{1,256});\s*p=(win32|darwin);\s*u=([\x21-\x3a\x3c-\x7e]{1,128})$/
    .exec(request.headers.get('x-elanous-desktop') ?? '');
  if (!match || !valid(match[1])) return null;
  return { version: match[1]!, platform: match[2] as DesktopReport['platform'], update_outcome: match[3]! };
}

async function fetchLatest(get: FeedFetch): Promise<Latest> {
  const policy = parse(readFileSync(join(dirname(COMPUTE_GRANT_POLICY_PATH), 'desktop-update-feed.yaml'), 'utf8'));
  const response = await get(new URL('pointer.json', policy.public_feed_base), {
    signal: AbortSignal.timeout(policy.verify.request_timeout_ms),
  });
  if (!response.ok) throw new Error('Feed unavailable');
  const pointer = await response.json();
  const stable = pointer?.channels?.stable;
  const win32 = stable?.win32?.version ?? stable?.version;
  const darwin = stable?.darwin?.version ?? stable?.version;
  if (pointer?.v !== 1 || (win32 == null && darwin == null) || ![win32, darwin].every(v => v === undefined ||
    typeof v === 'string' && v.trim() === v && valid(v))) throw new Error('Invalid pointer');
  return { win32, darwin };
}

// Share the in-flight read across a class. Failed attempts also start a cooldown.
export function desktopFeed(get: FeedFetch = fetch, now = Date.now) {
  let last: Latest | null = null;
  let pending: Promise<Latest | null> | undefined;
  let retryAt = -Infinity;
  const refresh = (ttl: number): Promise<Latest | null> => {
    if (pending) return pending;
    if (now() < retryAt) return Promise.resolve(last);
    pending = fetchLatest(get).then(value => last = value, () => {
      debug.log('grant.desktop', 'feed-unavailable', { cached: !!last });
      return last;
    }).finally(() => { retryAt = now() + ttl; pending = undefined; });
    return pending;
  };
  return {
    refresh,
    cached(ttl: number) {
      if (!pending && now() >= retryAt) void refresh(ttl);
      return last;
    },
  };
}

export function criticalFor(version: string, key: string | null): boolean {
  if (!key) return false;
  try {
    const min = key.split('.').reduce<unknown>((obj, part) =>
      obj && typeof obj === 'object' ? (obj as Record<string, unknown>)[part] : undefined, getUserConfig().raw);
    return typeof min === 'string' && !!valid(min) && lt(version, min);
  } catch { return false; }
}

export function formatVersions(rows: DesktopSeen[], latest: Latest | null, json: boolean) {
  const counts: Record<string, number> = {};
  const targets = new Set<string>();
  const seats = rows.map(row => {
    counts[row.version] = (counts[row.version] ?? 0) + 1;
    const target = latest?.[row.platform];
    targets.add(target ?? 'unknown');
    const status = !target ? 'unknown' : lt(row.version, target) ? 'behind'
      : eq(row.version, target) ? 'latest' : 'unknown';
    return { ...row, status };
  });
  const comparable = latest !== null && seats.every(seat => seat.status !== 'unknown');
  const onLatest = comparable ? seats.filter(r => r.status === 'latest').length : null;
  const behind = comparable ? seats.filter(r => r.status === 'behind') : null;
  const label = !latest ? 'unknown' : targets.size === 1 ? [...targets][0]
    : latest.win32 === latest.darwin ? latest.win32 : `win32 ${latest.win32 ?? 'unknown'} / darwin ${latest.darwin ?? 'unknown'}`;
  const summary = `${rows.length} seats · ${onLatest ?? 'unknown'} on latest ${label} · ${behind?.length ?? 'unknown'} behind`;
  if (json) return JSON.stringify({ summary, latest, counts, onLatest, behind, seats }, null, 2);
  return [summary, ...Object.entries(counts).map(([version, n]) => `${version} · ${n}`),
    ...seats.map(r => `${r.name.replace(/[\x00-\x1f\x7f]/g, ' ')} · ${r.platform} · ${r.version} · ${r.update_outcome} · ${r.seen_at} · ${r.status}`)].join('\n');
}
