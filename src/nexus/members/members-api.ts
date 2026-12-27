// Public-build stand-in for src/nexus/members/members-api.ts (release/public-export.yaml `replace:`). Every request is refused with a reason; nobody is signed in and nothing is written.
export const MEMBER_SERVER_ABSENT = 'The member server is not part of this package. Sign in and connect this computer with the Elanous service.';

export interface MembersApi {
  readonly capabilityProviders?: import('../../graph-runner/capabilities.js').GraphCapabilityRegistry;
  handle(request: Request, networkKey?: string): Promise<Response | undefined>;
  authMethodForRequest?(request: Request): 'email' | 'google' | null;
  publicUserSlugForApp?(appSlug: string): string | null;
  handleToken?(request: Request): Promise<Response>;
  memberForScope?(request: Request, scope: string, audience?: string): import('./member-store.js').MemberAccessMatch | null;
  sessionBinding?(request: Request): { memberId: string; sessionDigest: string } | null;
  activeSessionDigest?(memberId: string, sessionDigest: string): boolean;
}

type OwnerStore = Pick<import('./member-store.js').MemberStore, 'memberPlanForMember' | 'publicUserSlugForMember'>;
type OwnerSession = { readonly sessionToken: string; readonly expiresAt: string };

/** What the host passes in. The callbacks are typed so that the host's code reads the same; none of them is ever called. */
export interface MembersApiOptions {
  readonly store: import('./member-store.js').MemberStore;
  readonly pinPublicHandle?: (handle: string, memberId: string) => void;
  readonly webChatHandoff?: {
    readonly issue: (input: { readonly handle: string; readonly memberId: string }) => string | undefined;
    readonly revokeDerivedForMember: (memberId: string) => unknown;
  };
  readonly issueOwnerSession?: (appId: string, memberId: string) => OwnerSession;
  readonly issueEmailOwnerSession?: (appId: string, memberId: string) => OwnerSession;
  readonly appMounted?: (appSlug: string) => boolean;
  readonly resolveVerifiedOwner?: (appSlug: string, credential: string, members: OwnerStore) => unknown;
  readonly resolveVerifiedMemberOwner?: (credential: string, members: OwnerStore) => unknown;
  readonly publicAppUrl?: (slot: { readonly appSlug: string }) => string | null;
  readonly [other: string]: unknown;
}

export function createConfiguredMembersApi(_options: MembersApiOptions): MembersApi {
  return {
    handle: async () => Response.json(
      { error: 'member-server-not-in-this-package', message: MEMBER_SERVER_ABSENT },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    ),
  };
}
