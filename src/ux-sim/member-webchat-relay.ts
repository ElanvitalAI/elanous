import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createRelayAutoAppRegistrar, type RelayPublicPolicySnapshot } from '../relay/public-app-auto-registration.js';
import { createRelayWebChatLedger, createWebChatHandoffLedger, membersApiWebChatServingGate } from '../nexus/api/http-server.js';
import type { MemberStore } from '../nexus/members/member-store.js';

/** One isolated host. Bind it to the signed-up member independently of the handle claim.
 * The registrar must accept the claim and read the pin back before the host advertises it. */
export function createMemberWebChatRelay(root: string) {
  const host = {};
  const pins = createRelayWebChatLedger(host);
  const handoffs = createWebChatHandoffLedger(host);
  const server = randomBytes(32).toString('hex');
  const hostKey = randomBytes(32).toString('base64url');
  const owners = new Map<string, string>();
  let store: MemberStore | undefined;
  let routes: RelayPublicPolicySnapshot['publicDispatchRoutes'] = new Map();
  const registrar = createRelayAutoAppRegistrar({
    file: join(realpathSync(root), 'pins.json'), domain: 'elanous.app',
    staticPolicy: () => ({
      trustedHostKeys: new Map([[server, hostKey]]), hostOwnerMemberIds: owners,
      publicDispatchRoutes: new Map(), publicReadableApps: new Set<string>(), publicVisitorWritePolicies: [],
      publicHandleClaimOwners: new Map(store?.handleClaims().map(({ handle, memberId }) => [handle, memberId])),
    }),
    apply: policy => { routes = policy.publicDispatchRoutes; },
  });
  const query = (user: string, memberId: string) => {
    const route = routes.get(user);
    return route?.serverId === server && route.ownerMemberId === memberId
      && registrar.queryHandlePin(server, memberId, { user, memberId });
  };
  pins.setPinQueryChannel(async (user, memberId) => query(user, memberId));
  return {
    pins, handoffs,
    bind(members: MemberStore, memberId: string) {
      if (store || !members.activeForAuth(memberId)) throw new Error('invalid test host owner');
      store = members;
      owners.set(server, memberId);
    },
    hooks: {
      pinPublicHandle(user: string, memberId: string) {
        registrar.pinHandle(server, memberId, { user, memberId });
        pins.recordPin(user, memberId, (async () => {
          if (!query(user, memberId)) throw new Error('relay pin was not confirmed');
        })());
      },
      webChatServing: membersApiWebChatServingGate(host, host),
      webChatHandoff: {
        issue({ handle, memberId }: { handle: string; memberId: string }) {
          const token = handoffs.issue(memberId, handle);
          return token ? `https://${handle}.elanous.app/app/chat/handoff?handoff-token=${encodeURIComponent(token)}` : undefined;
        },
        revokeDerivedForMember: handoffs.revokeDerivedForMember,
      },
    },
  };
}
