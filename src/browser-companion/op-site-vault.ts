import { debug } from '../debug/log.js';
import { execFile } from 'node:child_process';
import type { BitwardenPolicy } from './bitwarden-vault.js';
import policy from '../../graphs/policies/browser-external-vault.yaml';
import type { SiteCredential, SiteVault } from '../browser-shared/site-credentials.js';

export interface ExternalVaultPolicy {
  provider: string;
  op: { timeout_ms: number; max_bytes: number; sites: Record<string, SiteCredential> };
  bw?: BitwardenPolicy;
}
export const externalVaultPolicy = policy as ExternalVaultPolicy;
const unavailable = () => new Error('1Password sign-in unavailable. Check the service account and site references, then retry.');
const bound = (n: number, min: number, max: number) => Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : min;

/** Metadata-only presence; values are read only after fillSavedSignIn obtains consent.
 * No shell, interactive sign-in, inherited Connect credentials, raw errors, or value logging.
 */
export function opSiteVault(config: ExternalVaultPolicy['op'], env: NodeJS.ProcessEnv = process.env): SiteVault {
  const refs = (host: string): SiteCredential => {
    const row = Object.hasOwn(config.sites, host.toLowerCase()) ? config.sites[host.toLowerCase()] : undefined;
    if (!row) return {};
    for (const value of [row.username, row.password]) {
      if (value !== undefined && (typeof value !== 'string' || !/^op:\/\/[^/\r\n?]+\/[^/\r\n?]+\/(?:[^/\r\n?]+\/)?[^/\r\n?]+$/.test(value))) throw unavailable();
    }
    return { ...row };
  };
  const read = async (reference: string): Promise<string> => {
    if (!env.OP_SERVICE_ACCOUNT_TOKEN?.trim()) throw unavailable();
    return new Promise((resolve, reject) => {
      // An explicit allowlist excludes OP_CONNECT_*, OP_SESSION_* and unrelated process secrets.
      const childEnv = { PATH: env.PATH, HOME: env.HOME, SystemRoot: env.SystemRoot,
        OP_SERVICE_ACCOUNT_TOKEN: env.OP_SERVICE_ACCOUNT_TOKEN, OP_BIOMETRIC_UNLOCK_ENABLED: 'false' } as Partial<NodeJS.ProcessEnv> as NodeJS.ProcessEnv;
      const child = execFile('op', ['read', '--no-newline', reference], {
        env: childEnv, encoding: 'utf8', windowsHide: true,
        timeout: bound(config.timeout_ms, 1, 15000), killSignal: 'SIGKILL',
        maxBuffer: bound(config.max_bytes, 1, 65536),
      }, (error, stdout) => {
        if (error || !stdout) reject(unavailable());
        else resolve(stdout); // Preserve whitespace: it may be part of the password.
      });
      child.stdin?.end();
    });
  };
  return {
    async has(host) {
      const row = refs(host);
      return { username: !!row.username, password: !!row.password };
    },
    async read(host) {
      const row = refs(host);
      try {
        const password = row.password ? await read(row.password) : undefined;
        const username = row.username ? await read(row.username) : undefined;
        debug.log('browser.op', 'read-complete', { provider: 'op' });
        return { ...(username !== undefined ? { username } : {}), ...(password !== undefined ? { password } : {}) };
      } catch { debug.log('browser.op', 'read-failed', { provider: 'op', action: 'check-service-account-and-references' }); throw unavailable(); }
    },
  };
}
