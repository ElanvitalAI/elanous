import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemberStore } from './member-store.js';
import { createMembersApi } from './members-api.js';
import { routeRequest } from '../api/http-server.js';
import { createDevProxyRuntimeRef } from '../api/admin-dev-proxy.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { NexusEventBus } from '../api/event-bus.js';
import type { GoogleMemberIdentity } from './member-store.js';

// MEMBER-PUBLIC-URL-AUTO (0.4.17) — web signup completion auto-claims a public handle derived
// from the Google account ID (the Gmail local part; display name next when it leaves too
// little), with numeric suffixes (1, 2, …) on conflict, and sends the member straight home.
// Exhaustion falls back to the existing manual confirmation page; signup itself never fails.

function scenario(identity: GoogleMemberIdentity) {
  const root = mkdtempSync(join(tmpdir(), 'member-public-url-auto-'));
  const now = () => Date.parse('2026-11-16T00:00:00.000Z');
  const store = createMemberStore({ path: join(root, 'members.sqlite'), now });
  const api = createMembersApi({
    store,
    now,
    google: {
      redirectUri: 'https://api.example.test/v1/members/oauth/google/callback',
      complete: async () => ({ identity, intent: { consents: { privacy: 'v1', terms: 'v1' } } }),
    } as never,
    successRedirectUri: 'https://app.example.test/member',
    webOrigin: 'https://app.example.test',
  });
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  state.bus = new NexusEventBus();
  const opts = { state, eventBus: state.bus, registry: new TabRegistry(state), membersApi: api,
    metaApi: { bearerToken: 'synthetic-operator-only', noAuth: false } };
  const server = { requestIP: () => ({ address: '127.0.0.1' }) };
  const proxyRef = createDevProxyRuntimeRef();
  const route = (request: Request) => routeRequest(request, opts, server as never, null, proxyRef);
  const callback = async () => {
    const response = await route(new Request(
      'https://api.example.test/v1/members/oauth/google/callback?code=synthetic&state=s1',
      { headers: { host: 'api.example.test', cookie: '__Host-elanous_member_oauth_state=synthetic-state' } },
    ));
    return { status: response?.status, location: response?.headers.get('location') ?? null };
  };
  return { root, store, callback };
}

test('web signup auto-claims the Google-derived handle and lands home with zero manual steps', async () => {
  const scenario1 = scenario({ sub: 'auto-base', email: 'hong.gildong.1@gmail.test',
    emailVerified: true, name: 'Hong Gildong' });
  try {
    const result = await scenario1.callback();
    const memberId = scenario1.store.memberForGoogleSub('auto-base')?.id ?? '';
    expect({ status: result.status, location: result.location,
      handle: scenario1.store.handleForMember(memberId) }).toEqual({
      status: 303,
      location: 'https://api.example.test/v1/members/home',
      handle: 'honggildong1',
    });
  } finally { scenario1.store.close(); rmSync(scenario1.root, { recursive: true, force: true }); }
});

test('a taken base handle auto-claims the numeric suffix instead of blocking signup', async () => {
  const scenario2 = scenario({ sub: 'auto-suffix', email: 'honggildong@gmail.test',
    emailVerified: true, name: 'Hong Gildong' });
  try {
    const prior = scenario2.store.register({ sub: 'prior-owner', email: 'prior@example.test',
      emailVerified: true, name: 'Prior' }, { consents: { privacy: 'v1', terms: 'v1' } });
    scenario2.store.claimHandle(prior.id, 'honggildong');
    const result = await scenario2.callback();
    const memberId = scenario2.store.memberForGoogleSub('auto-suffix')?.id ?? '';
    // suggestAlternatives (the existing recommendation rule) enumerates numeric suffixes from 1.
    expect({ status: result.status, location: result.location,
      handle: scenario2.store.handleForMember(memberId) }).toEqual({
      status: 303,
      location: 'https://api.example.test/v1/members/home',
      handle: 'honggildong1',
    });
    expect(scenario2.store.handleForMember(prior.id)).toEqual('honggildong');
  } finally { scenario2.store.close(); rmSync(scenario2.root, { recursive: true, force: true }); }
});

// 20s explicit timeout: the 1000-row exhaustion seeding is SQLite-write bound and
// exceeded bun's 5s default on slow hosts (spot-aws 8.1s vs minim5 0.95s) — PREGATE-RED cause.
test('an exhausted suffix space falls back to the manual confirmation page without failing signup', async () => {
  const scenario3 = scenario({ sub: 'auto-exhaust', email: 'zig.zag@gmail.test',
    emailVerified: true, name: 'Zig Zag' });
  try {
    // Exhaustion means the base AND every numeric suffix the suggester can enumerate
    // (1..999) is taken — it skips taken candidates, so a partial band never blocks it.
    // One claim per distinct member: a second claim by the same member would trip the
    // 30-day handle-change cooldown.
    const blockers = ['zigzag', ...Array.from({ length: 999 }, (_, i) => 'zigzag' + String(i + 1))];
    for (const [index, handle] of blockers.entries()) {
      const blocker = scenario3.store.register({ sub: 'blocker-' + index, email: 'blocker' + index + '@example.test',
        emailVerified: true, name: 'Blocker ' + index }, { consents: { privacy: 'v1', terms: 'v1' } });
      scenario3.store.claimHandle(blocker.id, handle);
    }
    const result = await scenario3.callback();
    const memberId = scenario3.store.memberForGoogleSub('auto-exhaust')?.id ?? '';
    expect({ status: result.status, location: result.location,
      handle: scenario3.store.handleForMember(memberId) }).toEqual({
      status: 303,
      location: 'https://app.example.test/member',
      handle: null,
    });
  } finally { scenario3.store.close(); rmSync(scenario3.root, { recursive: true, force: true }); }
}, 20000);
