import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createMemberStore } from '../nexus/members/member-store.js';
import { createSpaceSystemDefaults } from './space-system-default.js';

test('space locks require active membership and an administrator, and do not cross spaces', () => {
  const members = createMemberStore({ path: ':memory:' });
  const db = new Database(':memory:');
  try {
    const register = (id: string) => members.register({ sub: id, email: `${id}@example.test`, emailVerified: true, name: id }, { consents: { privacy: 'v1', terms: 'v1' } });
    const admin = register('admin');
    const aMember = register('member-a');
    const bMember = register('member-b');
    const a = members.createOrg({ slug: 'space-a', displayName: 'A', createdBy: admin.id });
    const b = members.createOrg({ slug: 'space-b', displayName: 'B', createdBy: bMember.id });
    members.addOrgMember({ orgId: a.id, memberId: admin.id, role: 'org-admin' });
    members.addOrgMember({ orgId: a.id, memberId: aMember.id });
    members.addOrgMember({ orgId: b.id, memberId: bMember.id });
    const locks = createSpaceSystemDefaults(members, db, id => id === 'brand-a');
    expect(locks.resolveSpaceSystemDefault(a.id, aMember.id)).toBeNull();
    locks.lockSpaceSystem(a.id, 'brand-a', admin.id);
    expect(locks.resolveSpaceSystemDefault(a.id, aMember.id)).toBe('brand-a');
    expect(locks.resolveSpaceSystemDefault(b.id, bMember.id)).toBeNull();
    expect(() => locks.resolveSpaceSystemDefault(a.id, bMember.id)).toThrow();
    expect(() => locks.lockSpaceSystem(a.id, 'brand-a', bMember.id)).toThrow();
    expect(() => locks.lockSpaceSystem(a.id, 'brand-a', aMember.id)).toThrow();
    expect(locks.canLockSpaceSystem(a.id, admin.id)).toBe(true);
    expect(locks.canLockSpaceSystem(a.id, aMember.id)).toBe(false);
    expect(() => locks.unlockSpaceSystem(a.id, aMember.id)).toThrow();
    expect(locks.resolveSpaceSystemDefault(a.id, aMember.id)).toBe('brand-a');
    locks.unlockSpaceSystem(a.id, admin.id);
    expect(locks.resolveSpaceSystemDefault(a.id, aMember.id)).toBeNull();
    expect(() => locks.lockSpaceSystem(a.id, 'missing', admin.id)).toThrow();
    expect(() => locks.resolveSpaceSystemDefault('missing', admin.id)).toThrow();
    members.removeOrgMember(a.id, aMember.id);
    expect(() => locks.resolveSpaceSystemDefault(a.id, aMember.id)).toThrow();
  } finally { db.close(); members.close(); }
});
