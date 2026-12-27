// VAULT-OWNER-BOUND-BACKUP test fixture: a synthetic member door and a vault that a person has called their own.
import { createHash } from 'node:crypto';
import * as service from './secret-backup-service.js';
import type { SecretBackupDeps, SecretBackupOptions } from './secret-backup-service.js';

/** The member behind a synthetic session: one session = one member, never two for the same text. */
export const syntheticMember = (session: string): string => `member-${createHash('sha256').update(session).digest('hex').slice(0, 12)}`;
type Org = { orgId: string; slug: string; companyLogin?: boolean };

/** Answers the account question for `inner`, which knows only the backup door. */
export function withAccount(inner: typeof fetch, orgs: (member: string) => readonly Org[] = () => []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(input instanceof Request ? input.url : input).pathname !== '/v1/members/org-code') return inner(input, init);
    const session = decodeURIComponent(new Headers(init?.headers).get('cookie')?.split('=')[1] ?? '');
    const memberId = syntheticMember(session);
    return Response.json({ memberId, memberships: orgs(memberId) });
  }) as typeof fetch;
}

const own = (options: SecretBackupOptions, deps: SecretBackupDeps): [SecretBackupOptions, SecretBackupDeps] =>
  options.baseUrl.startsWith('gs:') ? [options, deps] : [{ claim: { kind: 'personal' }, ...options }, {
    companyKeys: () => false, stateDir: `${options.identityFile}.state`, ...deps, fetch: withAccount(deps.fetch ?? fetch) }];
export const pushOwn = (options: SecretBackupOptions, deps: SecretBackupDeps = {}) => service.pushSecretBackup(...own(options, deps));
export const restoreOwn = (options: Parameters<typeof service.restoreSecretBackup>[0], deps: SecretBackupDeps = {}) =>
  service.restoreSecretBackup(...own(options, deps));
export const statusOwn = (options: SecretBackupOptions, deps: SecretBackupDeps = {}) => service.statusSecretBackup(...own(options, deps));
