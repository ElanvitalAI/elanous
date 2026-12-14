// MEMBER-APP-ADDRESS-NO-INVITE-1213 (대표 12-13 16:0x «초대받은 회원만 앱 주소를 열 수 있다는 것 — 없애시죠»):
// every signed-up member may open an app address. The old OP 11-18 (B) rule (no event code → no app slot) is gone —
// in the store, in the route, and on the page. A member who joined with an event code keeps the same behaviour.
import { afterEach, expect, test } from 'bun:test';
import { renderMemberHomePage, type MemberHomePageInput } from './member-home-page.js';
import { createMemberStore } from './member-store.js';
import { createMembersApi } from './members-api.js';

const base: MemberHomePageInput = {
  name: '회원 A', email: 'a@example.test', publicId: 'membera',
  referralUrl: 'https://elanous.ai/r/membera',
  membership: { label: '무료 멤버', note: '유료 멤버십은 2027년 2월 시작 예정입니다' },
  connection: { linked: true, recheckUrl: '/v1/members/home' }, siteUrl: 'https://elanous.ai/', handleStepUrl: 'https://elanous.ai/members/',
  myElanous: { handleAddress: 'membera.elanous.app' },
  devices: [], nonce: 'fake-nonce',
};

const INVITE_ONLY_WORDING = /초대를\s*받아\s*가입한\s*회원부터/;

test('a member with no slot gets the open app-name form and no invite-only line', () => {
  const page = renderMemberHomePage({ ...base, appName: { slug: null } });
  expect(page).not.toMatch(INVITE_ONLY_WORDING);
  expect(page).not.toContain('data-member-app-name-needs-event-code');
  expect(page).toContain('<form id="app-name-form">');
  for (const id of ['app-name-input', 'app-name-check', 'app-name-save']) expect(page).not.toMatch(new RegExp(`id="${id}"[^>]*disabled`));
  expect(page).not.toContain("event-code-required");
});

const stores: ReturnType<typeof createMemberStore>[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });

function world() {
  const store = createMemberStore({ path: ':memory:' });
  stores.push(store);
  store.provisionEventCode({ code: 'HOME1', maxUses: Number.MAX_SAFE_INTEGER, startsAt: '2026-01-01T00:00:00Z', endsAt: '2099-01-01T00:00:00Z' });
  const api = createMembersApi({ store, google: { redirectUri: 'https://api.example.test/v1/members/oauth/google/callback' } as never,
    successRedirectUri: 'https://app.example.test/members/', webOrigin: 'https://app.example.test',
    appLifecycle: { ensureCreated: () => {}, events: () => [] } as never });
  const join = (name: string, eventCode?: string) => {
    const m = store.register({ sub: name, email: `${name}@example.test`, emailVerified: true, name },
      { consents: { privacy: 'v1', terms: 'v1' }, ...(eventCode ? { eventCode } : {}) });
    const cookie = `__Host-elanous_member_session=${store.createSession(m.id).token}`;
    return { id: m.id, cookie };
  };
  const home = async (cookie: string) => {
    const response = await api.handle(new Request('https://api.example.test/v1/members/home', { headers: { cookie } }));
    expect(response?.status).toBe(200);
    return await response!.text();
  };
  const createSlot = async (cookie: string, appSlug: string) => {
    const response = await api.handle(new Request('https://api.example.test/v1/members/app-slot', {
      method: 'POST', headers: { cookie, origin: 'https://app.example.test', 'content-type': 'application/json' },
      body: JSON.stringify({ appSlug }) }));
    return { status: response!.status, json: await response!.json() as Record<string, unknown> };
  };
  return { store, join, home, createSlot };
}

test('scene: a new member without any code → home card is open → the app address is created', async () => {
  const { store, join, home, createSlot } = world();
  const plain = join('nocode');
  expect(store.appSlotForMember(plain.id)).toBeNull();
  const page = await home(plain.cookie);
  expect(page).not.toMatch(INVITE_ONLY_WORDING);
  expect(page).toContain('<form id="app-name-form">');
  const created = await createSlot(plain.cookie, 'my-notes');
  expect(created.status).toBe(201);
  expect((created.json.appSlot as { appSlug: string }).appSlug).toBe('my-notes');
  expect(store.appSlotForMember(plain.id)?.appSlug).toBe('my-notes');
});

test('scene: a member who joined with an event code keeps the same behaviour (slot at signup · rename form)', async () => {
  const { store, join, home, createSlot } = world();
  const evented = join('withcode', 'HOME1');
  const slot = store.appSlotForMember(evented.id);
  expect(slot).not.toBeNull();
  const page = await home(evented.cookie);
  expect(page).not.toMatch(INVITE_ONLY_WORDING);
  expect(page).toContain('<form id="app-name-form">');
  expect((await createSlot(evented.cookie, 'again')).json).toEqual({ error: 'app-slot-already-exists' });
});
