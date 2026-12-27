// Public-build stand-in for src/nexus/members/member-store.ts (release/public-export.yaml `replace:`). This copy knows no members: reading the list of claims gives nothing, and everything else says why it cannot answer.
const absent = (): never => { throw new Error('The member server is not part of this package. Sign in and connect this computer with the Elanous service.'); };

export interface MemberProfile { readonly id: string; readonly email: string; readonly name: string }
export interface MemberKeyInfo { readonly id: string; readonly name: string; readonly createdAt: string; readonly lastUsedAt: string | null }
export interface IssuedMemberKey extends MemberKeyInfo { readonly key: string }
export interface MemberAccessMatch { readonly memberId: string; readonly keyId: string; readonly scopes: string[]; readonly audience: string | null }
export interface MemberPlanEntitlements { readonly plan: string; readonly entitlements: Readonly<Record<string, unknown>> }
export interface MemberSignupIntent {
  readonly consents: Readonly<Record<string, string>>;
  readonly newsletterPreference?: { readonly choice: 'opted_in' | 'declined'; readonly revision: 'newsletter-v1' };
  readonly referrerMemberId?: string;
  readonly legacyPublicId?: string;
  readonly referralCode?: string;
  readonly eventCode?: string;
  readonly orgCode?: string;
  readonly orgRequest?: { readonly companyName: string; readonly contactNote?: string };
}

export interface MemberStore {
  handleClaims(): Array<{ readonly handle: string; readonly memberId: string }>;
  memberForSession(token: string, now?: string): MemberProfile | null;
  activeForAuth(memberId: string): boolean;
  orgsForMember(memberId: string): Array<{ readonly id: string; readonly displayName: string; readonly status: string }>;
  listOrgsForMember(memberId: string): Array<{ readonly orgId: string; readonly role: 'member' | 'org-admin'; readonly leftAt: string | null }>;
  getOrg(idOrSlug: string): { readonly id: string; readonly status: 'active' | 'grace' | 'suspended' } | null;
  appSlotForMember(memberId: string): { readonly appSlug: string; readonly memberId: string } | null;
  memberPlanForMember(memberId: string): MemberPlanEntitlements | null;
  isActiveMemberKeyId(memberId: string, keyId: string): boolean;
  publicUserSlugForMember(memberId: string): string | null;
  memberForPublicUserSlug(userSlug: string): string | null;
  createMemberKey(memberId: string, name: string, now?: string, deliver?: (issued: IssuedMemberKey) => void): IssuedMemberKey;
  listMemberKeys(memberId: string): MemberKeyInfo[];
  revokeMemberKey(memberId: string, keyId: string, now?: string): boolean;
  rotateMemberKey(memberId: string, keyId: string, now?: string, deliver?: (issued: IssuedMemberKey) => void): IssuedMemberKey;
  close(): void;
}

/** What the shipped code asks of the store; the real one may answer later. */
export type MemberServerStore = MemberStore;

export function createMemberStore(_options?: object): MemberStore {
  return {
    handleClaims: () => [], close: () => {},
    memberForSession: absent, activeForAuth: absent, orgsForMember: absent, listOrgsForMember: absent, getOrg: absent,
    appSlotForMember: absent, memberPlanForMember: absent, isActiveMemberKeyId: absent, publicUserSlugForMember: absent,
    memberForPublicUserSlug: absent, createMemberKey: absent, listMemberKeys: absent, revokeMemberKey: absent, rotateMemberKey: absent,
  };
}
