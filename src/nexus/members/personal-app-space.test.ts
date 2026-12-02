import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePublicAppHost } from '../../relay/relay-server.js';
import { publicAppAddress } from '../apps/console-address.js';
import { createMemberStore } from './member-store.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDb(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return join(dir, 'members.sqlite');
}

function register(store: ReturnType<typeof createMemberStore>, sub: string, email: string, name: string, eventCode?: string) {
  return store.register(
    { sub, email, emailVerified: true, name },
    { consents: { privacy: 'v1', terms: 'v1' }, ...(eventCode ? { eventCode } : {}) },
    '2026-12-01T00:00:00.000Z',
    false,
  );
}

describe('PERSONAL-APP-SPACE', () => {
  test('migrates legacy member_app_slots (member_id UNIQUE) cleanly without losing existing slots or breaking foreign keys', () => {
    const dbPath = tempDb('personal-app-migrate-');
    const legacy = new Database(dbPath, { create: true });
    legacy.exec(`
      CREATE TABLE members (
        id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL COLLATE NOCASE UNIQUE,
        name TEXT NOT NULL, referral_code TEXT NOT NULL UNIQUE, invited_by TEXT REFERENCES members(id),
        event_code TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE member_plan_catalog (plan TEXT PRIMARY KEY, entitlements_json TEXT NOT NULL);
      CREATE TABLE member_app_slots (
        app_id TEXT PRIMARY KEY, member_id TEXT NOT NULL UNIQUE REFERENCES members(id),
        template_slug TEXT NOT NULL, created_at TEXT NOT NULL, lifecycle_event_json TEXT NOT NULL, app_slug TEXT
      );
      INSERT INTO member_plan_catalog (plan, entitlements_json) VALUES ('free', '{}');
      INSERT INTO members (id, google_sub, email, name, referral_code, invited_by, event_code, created_at, updated_at)
        VALUES ('m1', 'sub-m1', 'm1@example.com', 'Member One', 'REF11111', NULL, 'EV-1', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z');
      INSERT INTO member_app_slots (app_id, member_id, template_slug, created_at, lifecycle_event_json, app_slug)
        VALUES (
          'kaist-0123456789abcdef01234567',
          'm1',
          'next-app-lecture-scrap',
          '2026-11-21T00:00:00.000Z',
          '{"id":"evt-legacy-1","appId":"kaist-0123456789abcdef01234567","action":"created","environment":"live","actor":"user","outcome":"succeeded","occurredAt":"2026-11-21T00:00:00.000Z"}',
          'legacy-app'
        );
    `);
    legacy.close();

    const store = createMemberStore({ path: dbPath });
    try {
      expect(store.appSlotForMember('m1')?.appSlug).toBe('legacy-app');
      expect(store.appSlotsForMember('m1').length).toBe(1);

      // Plan grants apps.max = 2 -> member can add a second app slot alongside legacy-app
      store.provisionPlan({ plan: 'personal-two', entitlements: { 'apps.max': 2 } });
      expect(store.assignPlan('m1', 'personal-two')).toBe(true);
      expect(store.appMaxForMember('m1')).toBe(2);

      const second = store.createAppSlotForMember('m1', '2026-12-01T01:00:00.000Z', { appSlug: 'second-app' });
      expect(second.outcome).toBe('created');
      expect(store.appSlotsForMember('m1').map((s) => s.appSlug)).toEqual(['legacy-app', 'second-app']);
    } finally {
      store.close();
    }
  });

  test('enforces plan apps.max limit, prevents duplicate slugs, supports targeted rename and connect sessions, and preserves single-slot default', () => {
    const dbPath = tempDb('personal-app-max-');
    const store = createMemberStore({ path: dbPath });
    try {
      store.provisionEventCode({
        code: 'EV-2026',
        maxUses: 10, // 출처: 내부 문서 `ENTERPRISE-SPACE` §3c (test event fixture)
        startsAt: '2026-11-01T00:00:00.000Z',
        endsAt: '2026-12-31T00:00:00.000Z',
      });
      const single = register(store, 'sub-single', 'single@example.com', 'Single', 'EV-2026');
      expect(store.appMaxForMember(single.id)).toBe(1);
      // Registration with event code already created the single slot -> second create returns already-exists
      expect(store.createAppSlotForMember(single.id, '2026-12-01T00:01:00.000Z', { appSlug: 'extra' }).outcome).toBe('already-exists');

      // Multi-app plan (apps.max = 2)
      store.provisionPlan({ plan: 'personal-multi', entitlements: { 'apps.max': 2 } });
      const multi = register(store, 'sub-multi', 'multi@example.com', 'Multi');
      store.assignPlan(multi.id, 'personal-multi');
      expect(store.appMaxForMember(multi.id)).toBe(2);

      const s1 = store.createAppSlotForMember(multi.id, '2026-12-01T00:01:00.000Z', { appSlug: 'booth-one' });
      expect(s1.outcome).toBe('created');
      // Same slug rejected
      expect(store.createAppSlotForMember(multi.id, '2026-12-01T00:02:00.000Z', { appSlug: 'booth-one' })).toEqual({ outcome: 'slug-taken' });

      const s2 = store.createAppSlotForMember(multi.id, '2026-12-01T00:03:00.000Z', { appSlug: 'notes-two' });
      expect(s2.outcome).toBe('created');
      // 3rd slot exceeds apps.max = 2
      const overCap = store.createAppSlotForMember(multi.id, '2026-12-01T00:04:00.000Z', { appSlug: 'third-app' });
      expect(overCap.outcome).toBe('slot-limit-reached');
      if (overCap.outcome === 'slot-limit-reached') expect(overCap.limit).toBe(2);

      if (s1.outcome !== 'created' || s2.outcome !== 'created') throw new Error('expected created slots');
      expect(s1.slot.appId).not.toBe(s2.slot.appId);
      expect(store.appSlotsForMember(multi.id).map((s) => s.appSlug)).toEqual(['booth-one', 'notes-two']);

      // Targeted rename modifies only slot 2
      const renamed = store.renameAppSlotForMember(multi.id, 'notes-v2', '2026-12-01T00:05:00.000Z', s2.slot.appId);
      expect(renamed.outcome).toBe('renamed');
      expect(store.appSlotById(multi.id, s1.slot.appId)?.appSlug).toBe('booth-one');
      expect(store.appSlotById(multi.id, s2.slot.appId)?.appSlug).toBe('notes-v2');

      // Connect session succeeds for BOTH apps independently
      const c1 = store.issueMemberConnectSession!(multi.id, s1.slot.appId, '2026-12-01T00:06:00.000Z');
      const c2 = store.issueMemberConnectSession!(multi.id, s2.slot.appId, '2026-12-01T00:06:00.000Z');
      expect(store.memberForConnectSession!(c1.sessionToken, '2026-12-01T00:07:00.000Z')).toEqual({ memberId: multi.id, appId: s1.slot.appId });
      expect(store.memberForConnectSession!(c2.sessionToken, '2026-12-01T00:07:00.000Z')).toEqual({ memberId: multi.id, appId: s2.slot.appId });
    } finally {
      store.close();
    }
  });

  test('routes two personal apps for one member on <app>--<user>.elanous.app and returns HTTP 200 for each', async () => {
    const dbPath = tempDb('personal-app-http-');
    const store = createMemberStore({ path: dbPath });
    try {
      store.provisionPlan({ plan: 'personal-multi', entitlements: { 'apps.max': 3 } });
      const member = register(store, 'sub-http', 'http@example.com', 'HttpUser');
      store.assignPlan(member.id, 'personal-multi');
      const userSlug = store.claimHandle(member.id, 'alicedev');

      const app1 = store.createAppSlotForMember(member.id, '2026-12-01T00:01:00.000Z', { appSlug: 'planner' });
      const app2 = store.createAppSlotForMember(member.id, '2026-12-01T00:02:00.000Z', { appSlug: 'gallery' });
      if (app1.outcome !== 'created' || app2.outcome !== 'created') throw new Error('expected 2 slots');

      const url1 = new URL(publicAppAddress({ appSlug: app1.slot.appSlug, userSlug }));
      const url2 = new URL(publicAppAddress({ appSlug: app2.slot.appSlug, userSlug }));
      expect(url1.host).toBe(`planner--${userSlug}.elanous.app`);
      expect(url2.host).toBe(`gallery--${userSlug}.elanous.app`);

      // Spin up loopback HTTP server routing <app>--<user>.elanous.app via parsePublicAppHost + store lookup
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(req) {
          const host = req.headers.get('host') ?? '';
          const parsed = parsePublicAppHost(host, 'elanous.app');
          if (!parsed) return new Response('bad host', { status: 400 });
          const slot = store.appSlotBySlug(parsed.app);
          const ownerSlug = slot ? store.publicUserSlugForApp(slot.appSlug) : null;
          if (!slot || ownerSlug !== parsed.user) return new Response('not found', { status: 404 });
          return Response.json({ ok: true, appId: slot.appId, appSlug: slot.appSlug, userSlug: ownerSlug }, { status: 200 });
        },
      });
      try {
        const res1 = await fetch(`http://127.0.0.1:${server.port}/`, { headers: { host: url1.host } });
        expect(res1.status).toBe(200);
        expect(await res1.json()).toEqual({ ok: true, appId: app1.slot.appId, appSlug: 'planner', userSlug });

        const res2 = await fetch(`http://127.0.0.1:${server.port}/`, { headers: { host: url2.host } });
        expect(res2.status).toBe(200);
        expect(await res2.json()).toEqual({ ok: true, appId: app2.slot.appId, appSlug: 'gallery', userSlug });

        const resMissing = await fetch(`http://127.0.0.1:${server.port}/`, { headers: { host: `nonexistent--${userSlug}.elanous.app` } });
        expect(resMissing.status).toBe(404);
      } finally {
        server.stop(true);
      }
    } finally {
      store.close();
    }
  });
});
