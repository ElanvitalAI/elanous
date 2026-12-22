import policyFile from '../../graphs/policies/browser-external-vault.yaml';
import { BrowserActionError } from '../browser-shared/browser-agent-actions.js';
import { credentialHostFor, type CredentialRules, type SiteVault } from '../browser-shared/site-credentials.js';

export interface BitwardenPolicy {
  endpoint: string;
  loopback_hosts: string[];
  timeout_ms: number;
  max_response_bytes: number;
  items: Record<string, string>;
}

const defaults = policyFile.bw as BitwardenPolicy;

/** Presence comes from explicit item bindings, never a list of decrypted vault items. */
export function bitwardenSiteVault(rules: CredentialRules, policy: BitwardenPolicy): SiteVault {
  const unavailable = () => new BrowserActionError('eval-error', 'Bitwarden sign-in unavailable; check the item binding and unlock your local bw serve');
  let endpoint: URL;
  try { endpoint = new URL(policy.endpoint); } catch { throw unavailable(); }
  if (endpoint.protocol !== 'http:' || !defaults.loopback_hosts.includes(endpoint.hostname)
    || endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) throw unavailable();
  const bound = (host: string) => Object.hasOwn(policy.items, host) && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(policy.items[host]!)
    ? policy.items[host]!.toLowerCase() : undefined;
  const clamp = (n: number, max: number) => Number.isFinite(n) ? Math.max(1, Math.min(Math.floor(n), max)) : max;
  const timeout = clamp(policy.timeout_ms, defaults.timeout_ms);
  const maxBytes = clamp(policy.max_response_bytes, defaults.max_response_bytes);
  return {
    async has(host) { const present = !!bound(host); return { username: present, password: present }; },
    async read(host) {
      const id = bound(host);
      if (!id) throw unavailable();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const response = await fetch(new URL(`/object/item/${id}`, endpoint), { signal: controller.signal, redirect: 'error' });
        if (!response.ok || !response.body) { await response.body?.cancel(); throw unavailable(); }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > maxBytes) throw unavailable();
            chunks.push(chunk.value);
          }
        } finally { await reader.cancel(); }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const item = body?.data;
        const login = item?.login;
        if (body?.success !== true || typeof item?.id !== 'string' || item.id.toLowerCase() !== id || item?.type !== 1 || item.deletedDate
          || !Array.isArray(login?.uris) || !login.uris.some((entry: { uri?: unknown }) => {
            if (typeof entry?.uri !== 'string') return false;
            const target = credentialHostFor(entry.uri, rules);
            return 'host' in target && target.host === host;
          }) || typeof login.password !== 'string' || !login.password) throw unavailable();
        return { ...(typeof login.username === 'string' ? { username: login.username } : {}), password: login.password };
      } catch {
        // Remote errors, JSON and fetch messages may contain values. Never propagate them.
        throw unavailable();
      } finally { clearTimeout(timer); }
    },
  };
}
