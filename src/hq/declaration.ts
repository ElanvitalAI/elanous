// CLOUD-HQ-FORMAL (대표 12-03 14:1x «본부가 이사 왔으니 이것도 정식으로 바뀌는 게 맞습니다 · 정책 공백으로 보이네요»)
//
// S: 12-02 the HQ moved to a cloud host; the office hosts went dark for two days. Code still named the office HQ as the HQ
//    (resource-facts default `hq: true`), the office studio as the standby (`hq.standby ?? <office host>`) and the office
//    HQ as the transfer «home». OP papered the gaps by hand (policy reserved marks · an ssh ProxyCommand hack).
// C: «which host is the HQ» and «which host is its standby» had literal answers in code instead of one declaration.
// A: one reader. The HQ is the lease holder this host last confirmed (`<config>/hq/local.json` · the fact) and, when no
//    lease was ever seen here, federation.yaml `hq.authorityLocation` (the declaration). The standby is federation.yaml
//    `hq.standby` in the order graphs/policies/hq-standby.yaml `standby_order` names. No host literal; nothing declared → null.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';

export interface HqDeclaration {
  /** federation.yaml hq.authorityLocation (null when undeclared). */
  readonly authority: string | null;
  /** federation.yaml hq.standby.{warm,cloud} (each null when undeclared). */
  readonly standby: { readonly warm: string | null; readonly cloud: string | null };
  /** The holder in this host's last confirmed lease view (null when this host never saw one). */
  readonly leaseHolder: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** Pure: the hq block of a federation.yaml text and a lease cache text → the declaration. Malformed parts read as null. */
export function parseHqDeclaration(federationYaml: string | null, leaseCacheJson: string | null): HqDeclaration {
  let hq: Record<string, unknown> | null = null;
  try { hq = obj(obj(federationYaml ? parse(federationYaml) : null)?.hq); } catch { hq = null; }
  const sb = obj(hq?.standby);
  let leaseHolder: string | null = null;
  try { leaseHolder = str(obj(leaseCacheJson ? JSON.parse(leaseCacheJson) : null)?.holder); } catch { leaseHolder = null; }
  return { authority: str(hq?.authorityLocation), standby: { warm: str(sb?.warm), cloud: str(sb?.cloud) }, leaseHolder };
}

/** Pure: the HQ host — the lease holder (fact) before the declaration (intent). null = nobody declared or held one. */
export const hqHostOf = (d: HqDeclaration): string | null => d.leaseHolder ?? d.authority;

/** Pure: all declared standby slots in `order` (hq-standby.yaml standby_order) that are not the HQ itself, deduplicated. */
export function standbysOf(d: HqDeclaration, order: readonly string[]): readonly string[] {
  const hq = hqHostOf(d);
  const out: string[] = [];
  for (const slot of order) {
    const host = slot === 'warm' ? d.standby.warm : slot === 'cloud' ? d.standby.cloud : null;
    if (host && host !== hq && !out.includes(host)) out.push(host);
  }
  return out;
}

/** Pure: the standby — the first declared slot in `order` (hq-standby.yaml standby_order) that is not the HQ itself. */
export const standbyOf = (d: HqDeclaration, order: readonly string[]): string | null => standbysOf(d, order)[0] ?? null;

const readText = (path: string): string | null => { try { return existsSync(path) ? readFileSync(path, 'utf8') : null; } catch { return null; } };

/** Live: this config dir's federation.yaml ⊕ lease cache. Never throws. */
export function readHqDeclaration(configDir: string = getElanousConfigDir()): HqDeclaration {
  return parseHqDeclaration(readText(join(configDir, 'federation.yaml')), readText(join(configDir, 'hq', 'local.json')));
}

/** Live: the standby order from graphs/policies/hq-standby.yaml (unreadable → none: no standby is guessed). */
export function liveStandbyOrder(): readonly string[] {
  try {
    const { loadHqStandbyPolicy } = require('./standby-policy.js') as typeof import('./standby-policy.js');
    return loadHqStandbyPolicy().standbyOrder;
  } catch { return []; }
}

/** Live: all declared standby hosts in standby_order, or []. */
export const declaredStandbys = (configDir?: string): readonly string[] => standbysOf(readHqDeclaration(configDir), liveStandbyOrder());
/** Live: the declared standby host, or null. */
export const declaredStandby = (configDir?: string): string | null => declaredStandbys(configDir)[0] ?? null;
/** Live: the HQ host (lease holder ⊕ declaration), or null. */
export const declaredHqHost = (configDir?: string): string | null => hqHostOf(readHqDeclaration(configDir));
