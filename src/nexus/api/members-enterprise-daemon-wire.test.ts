// ENT-APP-SHARE-DAEMON-WIRE · ENT-DAEMON-ENTERPRISE-DBPATH (OP · 12-13 P0):
// the daemon's own members API (routeRequest → defaultMembersApi → createConfiguredMembersApi with the
// daemon's member store) must serve the enterprise bucket/market ledger and the app-share routes.
// No membersApi is injected here — this is the production boot wiring, only Google is never called.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDevProxyRuntimeRef } from "./admin-dev-proxy.js";
import { routeRequest, type NexusHttpServerOpts } from "./http-server.js";
import { setTestStateRoot } from "../paths.js";
import { createMemberStore } from "../members/member-store.js";
import { createEnterpriseBucketApi } from "../members/enterprise-bucket.js";
import type { SpaceHomeSnapshot } from "../members/space-home-contract.js";

const ORIGIN = "https://members.example.test";
const WEB = "https://app.example.test";
const cleanups: Array<() => void> = [];
const PRIOR_REDIRECT = process.env.GOOGLE_OAUTH_REDIRECT_URI;
const PRIOR_SUCCESS = process.env.MEMBER_SIGNUP_SUCCESS_REDIRECT_URI;
const PRIOR_PUBLIC_USER = process.env.ELANOUS_PUBLIC_APP_USER_ID;
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  setTestStateRoot(null);
  if (PRIOR_REDIRECT === undefined) delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
  else process.env.GOOGLE_OAUTH_REDIRECT_URI = PRIOR_REDIRECT;
  if (PRIOR_SUCCESS === undefined) delete process.env.MEMBER_SIGNUP_SUCCESS_REDIRECT_URI;
  else process.env.MEMBER_SIGNUP_SUCCESS_REDIRECT_URI = PRIOR_SUCCESS;
  if (PRIOR_PUBLIC_USER === undefined) delete process.env.ELANOUS_PUBLIC_APP_USER_ID;
  else process.env.ELANOUS_PUBLIC_APP_USER_ID = PRIOR_PUBLIC_USER;
});

test("daemon members API serves enterprise storage and app sharing from its own ledger", async () => {
  const root = mkdtempSync(join(tmpdir(), "ent-daemon-wire-"));
  setTestStateRoot(root);
  process.env.GOOGLE_OAUTH_REDIRECT_URI = `${ORIGIN}/v1/members/oauth/google/callback`;
  process.env.MEMBER_SIGNUP_SUCCESS_REDIRECT_URI = `${WEB}/members/`;
  process.env.ELANOUS_PUBLIC_APP_USER_ID = "alice";
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));

  // Seed through the same ledger file the daemon store opens (nexus/members/members.sqlite).
  const dbPath = join(root, "nexus", "members", "members.sqlite");
  const seed = createMemberStore({ path: dbPath });
  cleanups.push(() => seed.close());
  const org = seed.createOrg({
    slug: "k-company", displayName: "First Enterprise K", createdBy: "test",
    plan: "enterprise-trial", trialEndsAt: "2099-06-30T00:00:00.000Z",
  });
  seed.issueOrgSignupCode({ orgId: org.id, code: "K-JOIN-WIRE", maxUses: 5 });
  const join_ = (name: string, orgCode?: string) => seed.register(
    { sub: `sub-${name}`, email: `${name}@example.test`, emailVerified: true, name },
    { consents: { privacy: "v1", terms: "v1" }, ...(orgCode ? { orgCode } : {}) },
  );
  const alice = join_("alice");
  const bob = join_("bob", "K-JOIN-WIRE");
  const outsider = join_("outsider");
  const admin = join_("admin");
  seed.addOrgMember({ orgId: org.id, memberId: admin.id, role: "org-admin" });
  const lapsed = seed.createOrg({
    slug: "k-lapsed", displayName: "Lapsed Trial", createdBy: "test",
    plan: "enterprise-trial", trialEndsAt: "2020-01-01T00:00:00.000Z",
  });
  seed.provisionPlan({ plan: "wire-test-apps", entitlements: { "apps.max": 2 } });
  seed.assignPlan(alice.id, "wire-test-apps");
  expect(seed.createAppSlotForMember(alice.id, undefined, { appSlug: "k-demo" }).outcome).toBe("created");
  const bucket = createEnterpriseBucketApi({ dbPath, memberStore: seed });
  bucket.setOrgQuota(org.id, { maxBytes: 1000, maxFiles: 10, maxFileBytes: 1000 });
  bucket.close();

  // A private capability registry key keeps this daemon resolver isolated from other test files.
  const opts = {
    capabilityProviders: {},
    appHost: { slugs: ["k-demo"], handle: () => undefined },
  } as unknown as NexusHttpServerOpts;
  const proxy = createDevProxyRuntimeRef();
  const route = (path: string, token: string | null, init: RequestInit = {}) => routeRequest(
    new Request(new URL(path, ORIGIN), {
      ...init,
      headers: { ...(token ? { cookie: `__Host-elanous_member_session=${token}` } : {}), ...(init.headers as Record<string, string> ?? {}) },
    }),
    opts, {} as never, null, proxy,
  );
  const expectPersonalApp = async () => {
    const listing = await route("/v1/space/apps", alice.session.token);
    expect(listing?.status).toBe(200);
    expect(await listing!.json()).toMatchObject({
      personalApps: [{ appSlug: "k-demo", title: "k-demo", appUrl: "https://k-demo--alice.elanous.app/" }],
    });
  };
  await expectPersonalApp();
  seed.addOrgMember({ orgId: org.id, memberId: alice.id });
  seed.addOrgMember({ orgId: lapsed.id, memberId: alice.id });

  // D3: space home shows the org with live storage (was storage:null — bucket route off in the daemon).
  const home = await route("/v1/space/home", alice.session.token);
  expect(home?.status).toBe(200);
  const snapshot = await home!.json() as SpaceHomeSnapshot;
  expect(snapshot.spaces[1]).toMatchObject({ slug: "k-company", role: "member", storage: { usedBytes: 0, limitBytes: 1000 } });
  expect((await route("/v1/orgs/k-company/bucket/files", alice.session.token))?.status).toBe(200);
  expect((await route("/v1/orgs/k-company/market/index.json", alice.session.token))?.status).toBe(200);

  // D2: app sharing is reachable through the daemon.
  const share = (token: string, origin = WEB) => route("/v1/orgs/k-company/apps/k-demo/share", token, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ title: "K Demo", appUrl: "https://k-demo--alice.elanous.app/" }),
  });
  expect((await share(alice.session.token, "https://evil.example.test"))?.status).toBe(403);
  expect((await share(bob.session.token))?.status).toBe(403); // not the slot owner
  const shared = await share(alice.session.token);
  expect(shared?.status).toBe(200);
  expect(shared?.headers.get("access-control-allow-origin")).toBe(WEB);

  expect(shared ? (await shared.json() as { app: { ownerMemberId: string } }).app.ownerMemberId : null).toBe(alice.id);
  // org-admin curates the live share (owner kept) but cannot start a share for a slot it does not own
  const curated = await route("/v1/orgs/k-company/apps/k-demo/share", admin.session.token, {
    method: "POST", headers: { origin: WEB, "content-type": "application/json" },
    body: JSON.stringify({ title: "K Demo (curated)", appUrl: "https://k-demo--alice.elanous.app/" }),
  });
  expect(curated?.status).toBe(200);
  expect((await curated!.json() as { app: { ownerMemberId: string; title: string } }).app).toMatchObject({ ownerMemberId: alice.id, title: "K Demo (curated)" });
  expect((await route("/v1/orgs/k-company/apps/other-app/share", admin.session.token, {
    method: "POST", headers: { origin: WEB, "content-type": "application/json" },
    body: JSON.stringify({ title: "Other", appUrl: "https://other.example.test/" }),
  }))?.status).toBe(403);
  // an expired trial is grace (read-only) for sharing, like bucket and space home
  const lapsedShare = await route("/v1/orgs/k-lapsed/apps/k-demo/share", alice.session.token, {
    method: "POST", headers: { origin: WEB, "content-type": "application/json" },
    body: JSON.stringify({ title: "K Demo", appUrl: "https://k-demo--alice.elanous.app/" }),
  });
  expect(lapsedShare?.status).toBe(403);
  expect(await lapsedShare!.json()).toMatchObject({ error: "org-grace-read-only" });
  // personal apps come from the member's own slots
  await expectPersonalApp();

  const access = await route("/v1/orgs/k-company/apps/k-demo/access", bob.session.token);
  expect(access?.status).toBe(200);
  expect(await access!.json()).toMatchObject({ allowed: true, accessKind: "org-member" });
  const listing = await route("/v1/space/apps", bob.session.token);
  expect(listing?.status).toBe(200);
  expect((await listing!.json() as { orgSharedApps: Array<{ appSlug: string }> }).orgSharedApps.map(a => a.appSlug)).toEqual(["k-demo"]);
  expect((await route("/v1/members/org-app-access?appSlug=k-demo", bob.session.token))?.status).toBe(200);
  expect((await route("/v1/members/org-app-access?appSlug=k-demo", outsider.session.token))?.status).toBe(401);
  expect((await route("/v1/orgs/k-company/apps/k-demo/access", null))?.status).toBe(401);

  const unshare = () => route("/v1/orgs/k-company/apps/k-demo/share", alice.session.token, {
    method: "DELETE", headers: { origin: WEB },
  });
  expect((await unshare())?.status).toBe(200);
  expect((await share(alice.session.token))?.status).toBe(200);
  seed.updateOrgPlan(org.id, "enterprise-trial", "2020-01-01T00:00:00.000Z");
  const expiredDelete = await unshare();
  expect(expiredDelete?.status).toBe(403);
  expect(await expiredDelete!.json()).toMatchObject({ error: "org-grace-read-only" });
  const retainedAccess = await route("/v1/orgs/k-company/apps/k-demo/access", bob.session.token);
  expect(await retainedAccess!.json()).toMatchObject({ allowed: true, accessKind: "org-member" });

  expect(seed.removeOrgMember(org.id, alice.id)).toBe(true);
  expect(seed.removeOrgMember(lapsed.id, alice.id)).toBe(true);
  await expectPersonalApp();
}, 30_000);
