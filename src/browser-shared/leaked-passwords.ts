import { createHash } from 'node:crypto';
import policy from '../../graphs/policies/desktop-browser.yaml';
import { siteAccountTag } from './site-credentials.js';

export type PasswordHealth = { site: string; reasons: Array<'leaked' | 'reused' | 'short'> };
export interface LeakOptions { enabled: boolean; fetch?: typeof fetch }
export type PasswordHealthResult = { sites: PasswordHealth[]; leakStatus: 'checked' | 'disabled' | 'unavailable' };

/** Runs in the vault process. Neither credential values nor their identifiers are returned. */
export async function localPasswordHealth(list: () => Promise<string[]>, read: (id: string) => Promise<string | undefined>, options?: LeakOptions): Promise<PasswordHealthResult> {
  const c = policy.credentials;
  const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped(c.id_prefix)}([a-z0-9][a-z0-9.-]{0,252})${escaped(c.password_suffix)}(?:-([0-9a-f]{16}))?$`);
  const ids = await list(), present = new Set(ids);
  const entries: Array<{ site: string; value: string }> = [];
  for (const id of ids) {
    const match = pattern.exec(id);
    if (!match) continue;
    const value = await read(id);
    if (typeof value !== 'string' || !value) throw new Error('saved sign-in unreadable');
    // A legacy sign-in and its matching account-tagged mirror are one credential, not reuse.
    if (!match[2]) {
      const username = await read(`${c.id_prefix}${match[1]}${c.username_suffix}`);
      if (username) {
        const tagged = `${id}-${siteAccountTag(match[1]!, username)}`;
        if (present.has(tagged) && await read(tagged) === value) continue;
      }
    }
    entries.push({ site: match[1]!, value });
  }
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.value, (counts.get(entry.value) ?? 0) + 1);
  const leaks = new Map<string, boolean>();
  let leakStatus: PasswordHealthResult['leakStatus'] = options?.enabled ? 'checked' : 'disabled';
  const endpoint = new URL(policy.password_health.endpoint);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith('/')) throw new Error('invalid leak service policy');
  if (options?.enabled) {
    try {
      for (const value of counts.keys()) {
        const fingerprint = createHash('sha1').update(value, 'utf8').digest('hex').toUpperCase();
        if (leaks.size) {
          // Space requests according to the configured external-service policy.
          await new Promise<void>(resolve => setTimeout(resolve, policy.password_health.spacing_ms));
        }
        const response = await (options.fetch ?? fetch)(`${policy.password_health.endpoint}${fingerprint.slice(0, 5)}`, {
          headers: { 'Add-Padding': 'true' }, redirect: 'error', signal: AbortSignal.timeout(policy.password_health.timeout_ms),
        });
        if (!response.ok || response.redirected) throw new Error('unavailable');
        const body = await response.text();
        const lines = body.trim().split(/\r?\n/);
        if (!body.trim() || lines.some(line => !/^[0-9A-F]{35}:\d+$/i.test(line))) throw new Error('invalid response');
        leaks.set(value, lines.some(line => line.slice(0, 35).toUpperCase() === fingerprint.slice(5) && Number(line.slice(36)) > 0));
      }
    } catch { leakStatus = 'unavailable'; }
  }
  const sites = entries.flatMap(({ site, value }) => {
    const reasons: PasswordHealth['reasons'] = [];
    if (leaks.get(value)) reasons.push('leaked');
    if (counts.get(value)! > 1) reasons.push('reused');
    if ([...value].length < policy.password_health.minimum_length) reasons.push('short');
    return reasons.length ? [{ site, reasons }] : [];
  });
  return { sites, leakStatus };
}
