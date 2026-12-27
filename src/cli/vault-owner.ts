// VAULT-OWNER-BOUND-BACKUP — whose vault is this? (내부 문서 `FREE-MEMBERSHIP` rule 7: personal and company never mix)
// S: `secret backup` sent every static key of this machine to whichever member was signed in, and restored any account's keys into it.
// C: company keys could travel to a personal account, and two people's keys could end up in one vault.
// A: one record per vault says whose it is. checkVaultOwner() is the only door: upload and restore both pass it. No record = ask the
//    person, never guess «personal». A vault that holds headquarters keys goes only to a company account.
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { readVaultMeta } from '../nexus/config/secrets/vault/meta.js';
import { defaultVaultDir } from '../nexus/config/secrets/vault/store.js';
import { privateText, writeBackupPrivate } from './private-file.js';

export type VaultKind = 'personal' | 'company';
/** Kept in this machine's state. `memberId` is absent while a company vault has not been bound to a member yet. */
export interface VaultOwner { readonly version: 1; readonly kind: VaultKind; readonly memberId?: string; readonly orgId?: string }
/** The part that travels inside the encrypted backup: what kind of vault it came from. */
export interface VaultOrigin { readonly kind: VaultKind; readonly orgId?: string }
/** `companyLogin`: the server says this sign-in is an account of that company (its confirmed e-mail is on the company's own domain).
 *  A personal account that merely belongs to the company is not one. */
export interface VaultAccount { readonly memberId: string; readonly orgs: readonly { readonly orgId: string; readonly slug: string; readonly name?: string; readonly companyLogin: boolean }[] }
/** The person's answer to «whose keys are these?». `org` (slug) is needed only when the account belongs to several companies. */
export interface VaultClaim { readonly kind: VaultKind; readonly org?: string }

export const vaultOwnerPath = (stateDir?: string): string => join(stateDir ?? elanousStateRoot(), 'secret-backup', 'vault-owner.json');
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200;

export function readVaultOwner(path: string): VaultOwner | null {
  if (!existsSync(path)) return null;
  let raw: Record<string, unknown> | null;
  try { raw = JSON.parse(privateText(path)) as Record<string, unknown> | null; } catch { throw new Error('BACKUP_OWNER_UNREADABLE'); }
  const { kind, memberId, orgId } = raw ?? {};
  // Unreadable is not «no owner»: it stops here instead of asking again over somebody's record.
  if (raw?.version !== 1 || (kind !== 'personal' && kind !== 'company') || (memberId !== undefined && !text(memberId))
    || (orgId !== undefined && !text(orgId)) || (memberId === undefined && kind === 'personal')
    || (kind === 'company') !== (memberId === undefined || orgId !== undefined)) throw new Error('BACKUP_OWNER_UNREADABLE');
  return { version: 1, kind, ...(memberId ? { memberId } : {}), ...(orgId ? { orgId } : {}) };
}

export function writeVaultOwner(path: string, owner: VaultOwner): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeBackupPrivate(path, JSON.stringify(owner));
}

/** Headquarters keys arrived in this vault (`secret ssot pull`): from now on it is a company vault. A personal record stays and refuses. */
export function markCompanyVault(stateDir?: string): void {
  const path = vaultOwnerPath(stateDir), owner = readVaultOwner(path);
  if (owner?.kind === 'personal') throw new Error('BACKUP_COMPANY_VAULT');
  if (!owner) writeVaultOwner(path, { version: 1, kind: 'company' });
}

/** The headquarters vault keeps its items in its own index; a machine that has one holds company keys. */
export function holdsCompanyVault(vaultDir: string = defaultVaultDir()): boolean {
  try { return readVaultMeta(vaultDir).items.length > 0; } catch { return true; } // an index that cannot be read is not «no company keys»
}

/** The signed-in account, from the member API's own answer. */
export function vaultAccount(value: unknown): VaultAccount {
  const { memberId, memberships } = (value ?? {}) as { memberId?: unknown; memberships?: unknown };
  if (!text(memberId) || !Array.isArray(memberships)) throw new Error('BACKUP_ACCOUNT_UNKNOWN');
  return { memberId, orgs: memberships.map((item: unknown) => {
    const { orgId, slug, displayName, companyLogin } = (item ?? {}) as { orgId?: unknown; slug?: unknown; displayName?: unknown; companyLogin?: unknown };
    if (!text(orgId) || !text(slug)) throw new Error('BACKUP_ACCOUNT_UNKNOWN');
    return { orgId, slug, ...(text(displayName) ? { name: displayName } : {}), companyLogin: companyLogin === true };
  }) };
}

export interface VaultOwnerQuestion {
  readonly owner: VaultOwner | null;
  readonly account: VaultAccount;
  readonly companyKeys: boolean;
  readonly claim?: VaultClaim;
  /** Restore only: where the backup came from (null = made before backups said so) and whether this vault has keys of its own. */
  readonly incoming?: { readonly origin: VaultOrigin | null; readonly vaultEmpty: boolean };
}

/** The one rule for upload and restore. Returns the owner to record once the work succeeded, or throws the reason; decides nothing by itself. */
export function checkVaultOwner(q: VaultOwnerQuestion): VaultOwner {
  const { owner, account, claim, incoming } = q;
  if (owner?.memberId && owner.memberId !== account.memberId) throw new Error('BACKUP_OWNER_MISMATCH');
  if (owner && claim && owner.kind !== claim.kind) throw new Error('BACKUP_OWNER_MISMATCH');
  const said = owner?.kind ?? claim?.kind;
  // Keys of a company never become personal, whatever was answered or recorded.
  if (q.companyKeys && said === 'personal') throw new Error('BACKUP_COMPANY_VAULT');
  const kind = said ?? (q.companyKeys ? 'company' : incoming?.vaultEmpty ? incoming.origin?.kind : undefined);
  if (!kind) throw new Error('BACKUP_OWNER_UNKNOWN');
  if (incoming?.origin && incoming.origin.kind !== kind) throw new Error('BACKUP_OWNER_MISMATCH');
  if (kind === 'personal') return { version: 1, kind, memberId: account.memberId };
  const wanted = owner?.orgId ?? incoming?.origin?.orgId;
  if (wanted && incoming?.origin?.orgId && wanted !== incoming.origin.orgId) throw new Error('BACKUP_OWNER_MISMATCH');
  // Headquarters keys need a sign-in of the company itself; for a vault without them, belonging to the company is enough.
  const orgs = q.companyKeys ? account.orgs.filter(item => item.companyLogin) : account.orgs;
  if (!orgs.length) throw new Error('BACKUP_COMPANY_ACCOUNT_REQUIRED');
  const org = wanted ? orgs.find(item => item.orgId === wanted)
    : claim?.org ? orgs.find(item => item.slug === claim.org) : orgs.length === 1 ? orgs[0] : undefined;
  if (!org) throw new Error(wanted || claim?.org ? 'BACKUP_COMPANY_ACCOUNT_REQUIRED' : 'BACKUP_COMPANY_CHOICE_REQUIRED');
  return { version: 1, kind, memberId: account.memberId, orgId: org.orgId };
}

/** What the member server may know about an upload it cannot read: whose kind of vault it is. Without this mark (an app from before
 *  the owner rule) it takes no keys at all, so an old app can never send a company's keys to a personal account. */
export const vaultMark = (owner: VaultOwner): Record<string, string> => ({ 'x-elanous-vault-kind': owner.kind,
  ...(owner.kind === 'company' && owner.orgId ? { 'x-elanous-vault-org': owner.orgId } : {}) });

export function vaultOrigin(value: unknown): VaultOrigin | null {
  if (value === undefined) return null;
  const { kind, orgId } = (value ?? {}) as { kind?: unknown; orgId?: unknown };
  if (kind === 'personal' && orgId === undefined) return { kind };
  if (kind === 'company' && text(orgId)) return { kind, orgId };
  throw new Error('BACKUP_CONTENT_INVALID');
}
