// PERSONAL-APP-SPACE — Personal app slots support multiple apps per member under apps.max and return 200 per app URL
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createMembersApi } from '../../../nexus/members/members-api.js';
import type { SimWorldScenario } from '../types.js';

const APP_HOST_TEST_KEY = 'sim-personal-app-space-key-with-at-least-256-bits-length';
const CONSENT = { privacy: 'v1', terms: 'v1' } as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PERSONAL-APP-SPACE',
    title: 'Personal app slots support multiple apps per member under apps.max and return 200 per app URL',
    async run(ctx) {
      const membersDbPath = join(ctx.universeRoot, 'members.sqlite');
      const appsRoot = join(ctx.universeRoot, 'apps');
      const authRoot = join(ctx.universeRoot, 'app-auth');
      const dbRoot = join(ctx.universeRoot, 'app-db');

      const mountedApps = [
        { slug: 'planner', title: 'Planner App', marker: 'Planner slot 200 body' },
        { slug: 'gallery', title: 'Gallery App', marker: 'Gallery slot 200 body' },
        { slug: 'bob-notes', title: 'Bob Notes', marker: 'Bob slot 200 body' },
      ] as const;

      for (const app of mountedApps) {
        const appDir = join(appsRoot, app.slug);
        mkdirSync(join(appDir, 'out'), { recursive: true });
        writeFileSync(
          join(appDir, 'app.yaml'),
          `apiVersion: elanous.app/v0\nslug: ${app.slug}\ntitle: ${app.title}\nfrontend: { kind: static-export, out: out }\nroles:\n  public: { via: public-read }\n`,
        );
        writeFileSync(join(appDir, 'out', 'index.html'), `<main>${app.marker}</main>`);
      }

      const store = createMemberStore({ path: membersDbPath });
      const lifecycleEvents: Array<{ appId: string; action: string }> = [];
      const api = createMembersApi({
        store,
        google: { redirectUri: 'https://api.example.test/v1/members/oauth/google/callback' } as never,
        successRedirectUri: 'https://app.example.test/members/',
        webOrigin: 'https://app.example.test',
        appLifecycle: {
          ensureCreated: (event: { appId: string; action: string }) => {
            if (!lifecycleEvents.some((e) => e.appId === event.appId && e.action === event.action)) {
              lifecycleEvents.push({ appId: event.appId, action: event.action });
            }
            return null;
          },
          events: (appId: string) => lifecycleEvents.filter((e) => e.appId === appId) as never,
        } as never,
      });

      const { appHost, issues } = loadNexusAppHost(appsRoot, undefined, {
        dir: authRoot,
        databaseDirectory: dbRoot,
        key: APP_HOST_TEST_KEY,
      });
      appHost.setPublicUserSlugResolver?.((appSlug) => api.publicUserSlugForApp?.(appSlug));

      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req) {
          return (await appHost.handle(req)) ?? new Response('not found', { status: 404 });
        },
      });

      try {
        ctx.recorder.step('provision-plans-and-members');
        store.provisionPlan({ plan: 'personal-two', entitlements: { 'apps.max': 2 } });
        const alice = store.register(
          { sub: 'sub-alice', email: 'alice@example.test', emailVerified: true, name: 'Alice' },
          { consents: CONSENT },
          '2026-12-06T00:00:00.000Z',
        );
        store.assignPlan(alice.id, 'personal-two');
        const aliceHandle = store.claimHandle(alice.id, 'alice');

        store.provisionEventCode({
          code: 'SIMBOB1',
          maxUses: 10,
          startsAt: '2026-01-01T00:00:00.000Z',
          endsAt: '2099-01-01T00:00:00.000Z',
        });
        const bob = store.register(
          { sub: 'sub-bob', email: 'bob@example.test', emailVerified: true, name: 'Bob' },
          { consents: CONSENT, eventCode: 'SIMBOB1' },
          '2026-12-06T00:00:00.000Z',
        );
        const bobHandle = store.claimHandle(bob.id, 'bob');
        const bobSlot = store.renameAppSlotForMember(bob.id, 'bob-notes', '2026-12-06T00:00:30.000Z');

        const aliceCookie = `__Host-elanous_member_session=${store.createSession(alice.id).token}`;
        const callApi = async (path: string, method = 'GET', body?: unknown) => {
          const response = await api.handle(new Request(`https://api.example.test${path}`, {
            method,
            headers: {
              cookie: aliceCookie,
              ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          }));
          const payload = await response?.json().catch(() => null) as Record<string, unknown> | null;
          return { status: response?.status ?? 0, json: payload };
        };

        ctx.recorder.step('create-two-slots-and-enforce-apps-max');
        const createFirst = await callApi('/v1/members/app-slot', 'POST', { appSlug: 'planner' });
        const createSecond = await callApi('/v1/members/app-slot', 'POST', { appSlug: 'gallery' });
        const createThird = await callApi('/v1/members/app-slot', 'POST', { appSlug: 'overflow' });
        const aliceSlots = store.appSlotsForMember(alice.id);

        const ownerFirst = await callApi('/v1/members/owner?appSlug=planner');
        const ownerSecond = await callApi('/v1/members/owner?appSlug=gallery');
        const ownerOther = await callApi('/v1/members/owner?appSlug=bob-notes');

        ctx.recorder.step('route-both-personal-app-urls-over-http');
        const hit = async (host: string) => {
          const res = await fetch(`http://127.0.0.1:${server.port}/`, { headers: { host } });
          return {
            status: res.status,
            appHostHeader: res.headers.get('x-nexus-app-host'),
            body: await res.text(),
          };
        };
        const plannerRes = await hit('planner--alice.elanous.app');
        const galleryRes = await hit('gallery--alice.elanous.app');
        const bobRes = await hit('bob-notes--bob.elanous.app');
        const wrongUserRes = await hit('planner--bob.elanous.app');
        const wrongAppRes = await hit('bob-notes--alice.elanous.app');
        const unknownAppRes = await hit('overflow--alice.elanous.app');

        const firstSlot = createFirst.json?.appSlot as { appId?: string; appSlug?: string; url?: string } | undefined;
        const secondSlot = createSecond.json?.appSlot as { appId?: string; appSlug?: string; url?: string } | undefined;

        const checks = [
          {
            name: 'multi-slot-and-apps-max',
            ok:
              issues.length === 0 &&
              aliceHandle === 'alice' &&
              bobHandle === 'bob' &&
              bobSlot.outcome === 'renamed' &&
              createFirst.status === 201 &&
              createSecond.status === 201 &&
              firstSlot?.appSlug === 'planner' &&
              secondSlot?.appSlug === 'gallery' &&
              firstSlot?.url === 'https://planner--alice.elanous.app/' &&
              secondSlot?.url === 'https://gallery--alice.elanous.app/' &&
              typeof firstSlot?.appId === 'string' &&
              typeof secondSlot?.appId === 'string' &&
              firstSlot.appId !== secondSlot.appId &&
              aliceSlots.length === 2 &&
              createThird.status === 409 &&
              createThird.json?.error === 'app-slot-limit-reached' &&
              createThird.json?.limit === 2 &&
              store.appMaxForMember(alice.id) === 2,
            detail: {
              issues: issues.length,
              createFirstStatus: createFirst.status,
              createSecondStatus: createSecond.status,
              createThirdStatus: createThird.status,
              createThirdJson: createThird.json,
              slotSlugs: aliceSlots.map((s) => s.appSlug),
            },
            reason: 'member could not create exactly two distinct slots under apps.max=2 with 409 rejection on 3rd slot',
          },
          {
            name: 'owner-and-lifecycle-for-both-apps',
            ok:
              ownerFirst.status === 200 &&
              ownerSecond.status === 200 &&
              ownerOther.status === 401 &&
              lifecycleEvents.some((e) => e.appId === firstSlot?.appId) &&
              lifecycleEvents.some((e) => e.appId === secondSlot?.appId),
            detail: {
              ownerFirst: ownerFirst.status,
              ownerSecond: ownerSecond.status,
              ownerOther: ownerOther.status,
              lifecycleCount: lifecycleEvents.length,
            },
            reason: 'owner check or lifecycle synchronization failed for second personal app slot',
          },
          {
            name: 'two-personal-apps-return-200-at-own-urls',
            ok:
              plannerRes.status === 200 &&
              plannerRes.appHostHeader === 'planner--alice.elanous.app' &&
              plannerRes.body.includes('Planner slot 200 body') &&
              !plannerRes.body.includes('Gallery slot 200 body') &&
              galleryRes.status === 200 &&
              galleryRes.appHostHeader === 'gallery--alice.elanous.app' &&
              galleryRes.body.includes('Gallery slot 200 body') &&
              !galleryRes.body.includes('Planner slot 200 body') &&
              bobRes.status === 200 &&
              bobRes.appHostHeader === 'bob-notes--bob.elanous.app' &&
              bobRes.body.includes('Bob slot 200 body'),
            detail: {
              planner: { status: plannerRes.status, host: plannerRes.appHostHeader },
              gallery: { status: galleryRes.status, host: galleryRes.appHostHeader },
              bob: { status: bobRes.status, host: bobRes.appHostHeader },
            },
            reason: 'both personal apps did not route to their own slots with HTTP 200 at <app>--<user>.elanous.app',
          },
          {
            name: 'cross-user-and-unowned-urls-404',
            ok:
              wrongUserRes.status === 404 &&
              wrongAppRes.status === 404 &&
              unknownAppRes.status === 404,
            detail: {
              wrongUserStatus: wrongUserRes.status,
              wrongAppStatus: wrongAppRes.status,
              unknownAppStatus: unknownAppRes.status,
            },
            reason: 'mismatched <app>--<user>.elanous.app or over-limit app did not return 404',
          },
        ];

        for (const check of checks) ctx.recorder.event('personal-app-space.check', check);
        ctx.recorder.event('simkit.metric', {
          aliceSlots: aliceSlots.length,
          appMax: store.appMaxForMember(alice.id),
          overCapStatus: createThird.status,
          plannerHttpStatus: plannerRes.status,
          galleryHttpStatus: galleryRes.status,
        });

        const failed = checks.find((check) => !check.ok);
        return failed
          ? { ok: false, reason: failed.reason, diff: `${failed.reason}: ${JSON.stringify(failed.detail)}` }
          : { ok: true };
      } finally {
        server.stop(true);
        appHost.close();
        store.close();
      }
    },
  },
];
