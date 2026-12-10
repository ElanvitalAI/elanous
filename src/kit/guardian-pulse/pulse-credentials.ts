import { codexAuthMeta, packCredentialHomes } from '../credential-keeper/index.js';
import type { CredentialIn } from '../../guardian-agent/keys.js';

/** 열쇠지기 live credentials — metadata only. A named codex account's elanous row only points at its CODEX_HOME (no expiry,
 *  lastRefresh = the import time): its real refresh time and access expiry live in `<codexHome>/auth.json` (last_refresh ·
 *  the access JWT's `exp` claim — the payload is decoded for that one number, the token never leaves this function). */
/** Test seam: the store rows, the auth.json reader and the pack homes (defaults = live). */
export type CredSources = {
  rows?: () => Array<{ provider: string; connected: boolean; expiresAt: number | null; lastRefresh: string | null; home: string | null }>;
  readAuth?: (path: string) => string;
  packHomes?: () => Array<{ account: string; home: string }>;
  real?: (h: string) => string;
  /** MOVED-HOME-RETIRED: a pack home that is gone on purpose → the marker name (`<home>.moved-<where>`) · null = not moved */
  movedAway?: (h: string) => string | null;
};
/** A home that no longer exists but left a `<home>.moved-<where>` sibling (12-03: `~/.codex-team-owner.moved-gcp1-1203`) moved
 *  on purpose — its login lives on the other host now. Absent with no marker stays absent (a real disconnect). */
export function movedAwayMarker(home: string): string | null {
  const { existsSync, readdirSync } = require('node:fs') as typeof import('node:fs');
  const { basename, dirname } = require('node:path') as typeof import('node:path');
  if (existsSync(home)) return null;
  try {
    const prefix = `${basename(home)}.moved-`;
    return readdirSync(dirname(home)).find(n => n.startsWith(prefix)) ?? null;
  } catch { return null; }
}
export function liveCredentials(src: CredSources = {}): CredentialIn[] {
  const out: CredentialIn[] = [];
  const { realpathSync } = require('node:fs') as typeof import('node:fs');
  const real = src.real ?? ((h: string) => { try { return realpathSync(h); } catch { return h; } });
  const seen = new Set<string>();
  const meta = (h: string) => codexHomeMeta(h, src.readAuth);
  const storeRows = src.rows ?? (() => {
    const o = require('../../oauth/store.js') as typeof import('../../oauth/store.js');
    return o.listProviders().map(p => { const c = o.oauthConnectionStatus(p); return { provider: p, connected: c.connected, expiresAt: c.expiresAt, lastRefresh: c.lastRefresh, home: (() => { try { return o.loadTokens(p)?.codexHome ?? null; } catch { return null; } })() }; });
  });
  try {
    for (const c of storeRows()) {
      const p = c.provider; const home = c.home;
      const cli = home ? meta(home) : null;
      // Terra #40656 r1 ①: a CODEX_HOME row whose auth.json cannot be read is disconnected/unknown — never the store's numbers —
      // and is not `seen` (a pack-declared home at that path is still checked below)
      if (home && !cli) { out.push({ provider: p, connected: false, expiresAt: null, lastRefresh: null, home, refreshable: false }); continue; }
      if (home) seen.add(real(home));
      // Terra #40656 r2 ①: a readable CODEX_HOME is the only truth for its login — an undecodable exp / missing last_refresh stays
      // null (unknown), never the store row's numbers
      out.push(cli ? { provider: p, connected: cli.connected, expiresAt: cli.expiresAt, lastRefresh: cli.lastRefresh, home: home!, refreshable: cli.refreshable }
        : { provider: p, connected: c.connected, expiresAt: c.expiresAt, lastRefresh: c.lastRefresh });
    }
  } catch { /* store unreadable → only the pack-declared homes below */ }
  // KEYS-PROACTIVE-REFRESH: the homes the seats actually run on (llm-accounts pack · providers.<p>.accounts.<a>.homes · overlay)
  const moved = src.movedAway ?? movedAwayMarker;
  for (const h of (src.packHomes ?? packCredentialHomes)()) {
    if (seen.has(real(h.home))) continue;
    // MOVED-HOME-RETIRED (12-10: «codex-home:team:~/.codex-team-owner disconnected» ×6 — the home moved to gcp1 12-03): a moved
    // home is not a disconnected login here — no row (the pack overlay should drop it; this keeps a stale overlay from alarming)
    if (moved(h.home) !== null) continue;
    seen.add(real(h.home));
    const cli = meta(h.home);
    // Terra #40656 r1 ②: the id carries the normalized full path — two homes with one basename never share a cooldown
    out.push({ provider: `codex-home:${h.account}:${real(h.home)}`, connected: !!cli?.connected, expiresAt: cli?.expiresAt ?? null, lastRefresh: cli?.lastRefresh ?? null, home: h.home, refreshable: cli?.refreshable ?? false });
  }
  return out;
}
/** `<codexHome>/auth.json` → {connected · expiresAt (JWT exp ms) · lastRefresh · refreshable} — null when unreadable. Values never returned. */
export function codexHomeMeta(home: string, read?: (p: string) => string): { connected: boolean; expiresAt: number | null; lastRefresh: string | null; refreshable: boolean } | null {
  return codexAuthMeta(home, read);
}
