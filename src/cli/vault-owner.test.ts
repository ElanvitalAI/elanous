import { expect, test } from 'bun:test';
import { checkVaultOwner, vaultAccount, vaultOrigin, type VaultOwnerQuestion } from './vault-owner.js';

const orgs = [{ orgId: 'o1', slug: 'one', companyLogin: false }, { orgId: 'o2', slug: 'two', companyLogin: true }];
const ask = (q: Partial<VaultOwnerQuestion>) => () => checkVaultOwner({ owner: null, account: { memberId: 'm', orgs: [] }, companyKeys: false, ...q });

test('a backup made before backups named their owner asks, even on an empty computer', () => {
  expect(ask({ incoming: { origin: null, vaultEmpty: true } })).toThrow('BACKUP_OWNER_UNKNOWN');
  expect(ask({ incoming: { origin: null, vaultEmpty: true }, claim: { kind: 'personal' } })()).toEqual({ version: 1, kind: 'personal', memberId: 'm' });
});

test('an account in several companies names one, and only one of its own', () => {
  const account = { memberId: 'm', orgs };
  expect(ask({ account, claim: { kind: 'company' } })).toThrow('BACKUP_COMPANY_CHOICE_REQUIRED');
  expect(ask({ account, claim: { kind: 'company', org: 'three' } })).toThrow('BACKUP_COMPANY_ACCOUNT_REQUIRED');
  expect(ask({ account, claim: { kind: 'company', org: 'two' } })().orgId).toBe('o2');
});

test('headquarters keys bind only to a sign-in the server calls the company\'s own', () => {
  const account = { memberId: 'm', orgs };
  expect(ask({ account, companyKeys: true })().orgId).toBe('o2');
  expect(ask({ account, companyKeys: true, claim: { kind: 'company', org: 'one' } })).toThrow('BACKUP_COMPANY_ACCOUNT_REQUIRED');
  expect(vaultAccount({ memberId: 'm', memberships: [{ orgId: 'o', slug: 's', companyLogin: 'true' }] }).orgs[0]!.companyLogin).toBe(false);
});

test('a person who left the company no longer reaches its vault', () => {
  expect(ask({ owner: { version: 1, kind: 'company', memberId: 'm', orgId: 'o1' } })).toThrow('BACKUP_COMPANY_ACCOUNT_REQUIRED');
});

test('an answer that is not an account, or an origin that is not one, is refused', () => {
  for (const value of [null, {}, { memberId: 'm' }, { memberId: 'm', memberships: [{}] }]) expect(() => vaultAccount(value)).toThrow('BACKUP_ACCOUNT_UNKNOWN');
  for (const value of [null, { kind: 'company' }, { kind: 'personal', orgId: 'x' }]) expect(() => vaultOrigin(value)).toThrow('BACKUP_CONTENT_INVALID');
});
