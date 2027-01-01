/** Which names of this computer's vault go to the member's other computers, and which of them are one sign-in. */
import { signUpMarkOf } from '../browser-shared/site-credentials.js';
import { findDeclaredCredentialSlot } from '../nexus/config/secrets/cred-slot-registry.js';
import { credentialSlotTransferClass } from '../nexus/config/secrets/cred-slot-schema.js';
import { isExportableMigrationStaticId } from './credentials-migration-bundle.js';

/** A saved website sign-in: `site:<host>:<part>`, or `…-<tag>` where one site has several accounts (the tag is a hash, not the account). */
const SITE = /^site:([a-z0-9][a-z0-9.-]{0,252}):(?:username|password|totp)(-[0-9a-f]{16})?$/;

export const isSiteSignInId = (id: string): boolean => SITE.test(id);
/** What `secret slot setup` saves. Not a login that renews itself (two computers would end each other's), and not a slot that only this computer declared. */
const isServiceSlot = (id: string): boolean => id.startsWith('cred:') && credentialSlotTransferClass(id) === 'static' && !findDeclaredCredentialSlot(id);
/** The sealed backup keeps its own fixed list (service keys); website sign-ins and slots travel only key by key. */
export const isMemberSyncId = (id: string): boolean => isExportableMigrationStaticId(id) || isSiteSignInId(id) || isServiceSlot(id);

/** A sign-in whose sign-up nobody saw succeed stays on its computer: elsewhere it would look like a real account. */
export function withoutOpenSignUps(ids: readonly string[]): string[] {
  const open = new Set(ids.flatMap(id => { const name = signUpMarkOf(id); return name ? [signInOf(name)] : []; }));
  return open.size ? ids.filter(id => !isSiteSignInId(id) || !open.has(signInOf(id))) : [...ids];
}

/** The name, the password and the code seed of one account are one thing to a person; every other key stands alone. */
export function signInOf(id: string): string {
  const site = SITE.exec(id);
  return site ? `site:${site[1]}${site[2] ?? ''}` : id;
}
