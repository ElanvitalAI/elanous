import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
  rmSync,
  realpathSync,
  fsyncSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { generateDaemonKeyPair, serverIdFromPublicKey } from "./channel.js";
import { connectRelayHost } from "./host-connector.js";
import {
  createRelayAutoAppRegistrar,
  loadAutoPublicAppRegistrations,
  loadRelayPublicPolicySnapshot,
  createRelayPublicPolicyReloader,
  validatedRelayPublicPolicySnapshot,
  type RelayPublicPolicySnapshot,
} from "./public-app-auto-registration.js";
import { isCanonicalPolicyPath, privateWindowsPolicyParent } from "../platform/windows-credential-root.js";
import { startRelayServer } from "./relay-server.js";

const serverId = "a".repeat(64);
const key = Buffer.alloc(32, 1).toString("base64url");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "relay-auto-policy-"));
  roots.push(root);
  const files = {
    trustedHostKeys: join(root, "keys.json"),
    hostOwnerMembers: join(root, "owners.json"),
    publicDispatch: join(root, "routes.json"),
    publicRead: join(root, "read.json"),
    publicHandleClaims: join(root, "claims.json"),
  };
  const put = (path: string, value: unknown) => {
    writeFileSync(path, JSON.stringify(value));
    chmodSync(path, 0o600);
  };
  put(files.trustedHostKeys, { [serverId]: key });
  put(files.hostOwnerMembers, { [serverId]: "owner-1" });
  put(files.publicDispatch, {
    routes: [{ user: "alice", serverId, ownerMemberId: "owner-1" }],
  });
  put(files.publicRead, { apps: [{ user: "alice", app: "tickets" }] });
  // No handle claims by default: every auto pin fails closed until a host
  // owner seeds the claim for a handle it owns.
  put(files.publicHandleClaims, {});
  return { files, put };
}

test("win32 accepts lowercase drive and mixed-case policy components", () => {
  expect(isCanonicalPolicyPath("c:\\users\\ALICE\\policy", {
    platform: "win32", realpath: () => "C:\\Users\\Alice\\Policy",
  })).toBe(true);
});

test("win32 rejects a junction even when its canonical spelling differs only in case", () => {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), "relay-profile-")));
  roots.push(profile);
  const target = mkdtempSync(join(profile, "target-"));
  const alias = join(profile, "policy");
  symlinkSync(target, alias, "junction");
  // Simulate case-equivalent realpath results while keeping the real junction metadata.
  const realpath = (path: string) => path === alias ? join(profile, "Policy") : realpathSync(path);
  expect(privateWindowsPolicyParent(alias, profile, { platform: "win32", realpath })).toBe(false);
});

test("win32 accepts a regular policy directory only under the profile", () => {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), "relay-profile-")));
  roots.push(profile);
  const parent = mkdtempSync(join(profile, "policy-"));
  const sibling = mkdtempSync(join(profile, "other-"));
  expect(privateWindowsPolicyParent(parent, profile)).toBe(true);
  expect(privateWindowsPolicyParent(parent, sibling)).toBe(false);
});

test("win32 accepts the selected config root and descendants but rejects aliases and siblings", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "relay-config-")));
  roots.push(root);
  const profile = mkdtempSync(join(root, "profile-"));
  const configDir = mkdtempSync(join(root, "config-"));
  const nested = mkdtempSync(join(configDir, "policy-"));
  const sibling = mkdtempSync(join(root, "sibling-"));
  const alias = join(configDir, "alias");
  symlinkSync(nested, alias, "junction");
  expect(privateWindowsPolicyParent(configDir, profile, { configDir })).toBe(true);
  expect(privateWindowsPolicyParent(nested, profile, { configDir })).toBe(true);
  expect(privateWindowsPolicyParent(sibling, profile, { configDir })).toBe(false);
  expect(privateWindowsPolicyParent(alias, profile, { configDir })).toBe(false);
  expect(privateWindowsPolicyParent(nested, undefined, { configDir })).toBe(true);
});

test("win32 refuses a policy junction even when its target is under the profile", () => {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), "relay-profile-")));
  roots.push(profile);
  const target = mkdtempSync(join(profile, "policy-"));
  const alias = join(profile, "alias");
  symlinkSync(target, alias, "junction");
  expect(privateWindowsPolicyParent(alias, profile)).toBe(false);
});

// Windows ACLs do not expose chmod drift and durable-dir never flushes a Windows directory.
const posixTest = test.skipIf(process.platform === "win32");

describe("complete relay policy reload", () => {
  test("bad intermediate files keep the prior route, then a complete new snapshot swaps it", async () => {
    const { files, put } = fixture();
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    const get = async (user: string) =>
      (
        await fetch(`http://127.0.0.1:${relay.port}/`, {
          headers: { host: `tickets--${user}.elanous.app` },
        })
      ).status;
    try {
      expect(await get("alice")).toBe(503);
      expect(await get("bobby")).toBe(404);
      put(files.publicDispatch, {
        routes: [{ user: "bobby", serverId, ownerMemberId: "owner-1" }],
      });
      expect(() =>
        loadRelayPublicPolicySnapshot(files, "elanous.app"),
      ).toThrow();
      expect(await get("alice")).toBe(503);
      put(files.publicRead, { apps: [{ user: "bobby", app: "tickets" }] });
      relay.reloadPublicPolicySnapshot(
        loadRelayPublicPolicySnapshot(files, "elanous.app"),
      );
      expect(await get("alice")).toBe(404);
      expect(await get("bobby")).toBe(503);
      expect(() =>
        relay.reloadPublicPolicySnapshot(
          validatedRelayPublicPolicySnapshot(
            {
              ...initial,
              hostOwnerMemberIds: new Map([[serverId, "owner-2"]]),
            },
            "elanous.app",
          ),
        ),
      ).toThrow();
      expect(await get("bobby")).toBe(503);
    } finally {
      relay.stop();
    }
  });

  posixTest("private file symlink and owner-mode drift refuse before touching a live snapshot", () => {
    const { files } = fixture();
    chmodSync(files.publicRead, 0o644);
    expect(() => loadRelayPublicPolicySnapshot(files, "elanous.app")).toThrow();
  });

  test("existing owner and pinned handle register GET, reject foreign authority, and undo exact grant", async () => {
    const { files } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const registration = {
      ownerId: "owner-1",
      serverId,
      user: "alice",
      app: "booking",
      deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
      grantId: "grant-1",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const request = (method: string) =>
      fetch(`http://127.0.0.1:${relay.port}/reserve`, {
        method,
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      expect((await request("GET")).status).toBe(401);
      expect(() =>
        registrar.register(serverId, "foreign-owner", registration),
      ).toThrow();
      expect(() =>
        registrar.register("b".repeat(64), "owner-1", registration),
      ).toThrow();
      expect(() =>
        registrar.register(serverId, "owner-1", {
          ...registration,
          user: "bobby",
        }),
      ).toThrow();
      expect(() =>
        registrar.register(serverId, "owner-1", {
          ...registration,
          visitorWrite: { user: "alice", app: "booking" },
        } as never),
      ).toThrow();
      expect((await request("GET")).status).toBe(401);
      registrar.register(serverId, "owner-1", registration);
      expect((await request("GET")).status).toBe(503);
      expect((await request("POST")).status).toBe(401);
      expect(() =>
        registrar.unregister(serverId, "owner-1", {
          user: "alice",
          app: "booking",
          deploymentId: registration.deploymentId,
          grantId: "wrong-grant",
        }),
      ).toThrow();
      expect((await request("GET")).status).toBe(503);
      registrar.unregister(serverId, "owner-1", {
        user: "alice",
        app: "booking",
        deploymentId: registration.deploymentId,
        grantId: registration.grantId,
      });
      expect((await request("GET")).status).toBe(401);
    } finally {
      relay.stop();
    }
  });

  test("authenticated product host control registers its app and anonymous GET reaches the app", async () => {
    const { files, put } = fixture();
    const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(13));
    const actualServerId = serverIdFromPublicKey(daemonKeys.publicKey);
    const signingKeys = generateKeyPairSync("ed25519");
    const der = signingKeys.publicKey.export({
      format: "der",
      type: "spki",
    }) as Buffer;
    const actualKey = der.subarray(-32).toString("base64url");
    put(files.trustedHostKeys, { [actualServerId]: actualKey });
    put(files.hostOwnerMembers, { [actualServerId]: "owner-1" });
    put(files.publicDispatch, {
      routes: [
        { user: "alice", serverId: actualServerId, ownerMemberId: "owner-1" },
      ],
    });
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    let registrar: ReturnType<typeof createRelayAutoAppRegistrar>;
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => ({ memberId: "owner-1" }),
      ...initial,
      autoAppRegistration: {
        register: (host, owner, input) =>
          registrar.register(host, owner, input),
        unregister: (host, owner, input) =>
          registrar.unregister(host, owner, input),
      },
    });
    registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const host = await connectRelayHost({
      relayUrl: `ws://127.0.0.1:${relay.port}/host`,
      daemonKeys,
      hostSigningKey: signingKeys.privateKey,
      getMemberToken: async () => "emt_fake_test_member",
      handleRequest: async () =>
        new Response("booking served", { status: 200 }),
    });
    const request = (method: string) =>
      fetch(`http://127.0.0.1:${relay.port}/reserve`, {
        method,
        headers: { host: "booking--alice.elanous.app" },
      });
    const registration = {
      ownerId: "owner-1",
      user: "alice",
      app: "booking",
      deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
      grantId: "grant-1",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    try {
      expect((await request("GET")).status).toBe(401);
      await expect(
        host.registerPublicApp({ ...registration, ownerId: "foreign" }),
      ).rejects.toThrow();
      expect((await request("GET")).status).toBe(401);
      await host.registerPublicApp(registration);
      const response = await request("GET");
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("booking served");
      expect((await request("POST")).status).toBe(401);
      await host.unregisterPublicApp({
        user: "alice",
        app: "booking",
        deploymentId: registration.deploymentId,
        grantId: registration.grantId,
      });
      expect((await request("GET")).status).toBe(401);
    } finally {
      host.close();
      relay.stop();
    }
  });

  // (출처: OP #106250) ⓑ1 리터럴 — 결속 집합(memberServiceHosts) 없이 reload 하면
  // 살아 있는 일반 호스트 연결이 닫히지 않는다(닫힘 0). 이전 회귀(OP #106214)에서는
  // undefined !== false 비교로 reload 때마다 일반 호스트 연결이 1008 로 닫혔다.
  test("policy reload without member-service binding keeps the living general host connection open", async () => {
    const { files, put } = fixture();
    const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(17));
    const actualServerId = serverIdFromPublicKey(daemonKeys.publicKey);
    const signingKeys = generateKeyPairSync("ed25519");
    const der = signingKeys.publicKey.export({
      format: "der",
      type: "spki",
    }) as Buffer;
    const actualKey = der.subarray(-32).toString("base64url");
    put(files.trustedHostKeys, { [actualServerId]: actualKey });
    put(files.hostOwnerMembers, { [actualServerId]: "owner-1" });
    put(files.publicDispatch, {
      routes: [
        { user: "alice", serverId: actualServerId, ownerMemberId: "owner-1" },
      ],
    });
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps-no-binding.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    let registrar: ReturnType<typeof createRelayAutoAppRegistrar>;
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => ({ memberId: "owner-1" }),
      ...initial,
      autoAppRegistration: {
        register: (host, owner, input) =>
          registrar.register(host, owner, input),
        unregister: (host, owner, input) =>
          registrar.unregister(host, owner, input),
      },
    });
    registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const host = await connectRelayHost({
      relayUrl: `ws://127.0.0.1:${relay.port}/host`,
      daemonKeys,
      hostSigningKey: signingKeys.privateKey,
      getMemberToken: async () => "emt_fake_test_member",
      handleRequest: async () => new Response("still alive", { status: 200 }),
    });
    const request = () =>
      fetch(`http://127.0.0.1:${relay.port}/reserve`, {
        method: "GET",
        headers: { host: "booking--alice.elanous.app" },
      });
    const registration = {
      ownerId: "owner-1",
      user: "alice",
      app: "booking",
      deploymentId: "dyn-42424242-4242-4242-8242-424242424242",
      grantId: "grant-1",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    try {
      await host.registerPublicApp(registration);
      expect((await request()).status).toBe(200);
      // 결속 집합 없는 reload — 파일 정적 스냅샷(등록 앱 미포함)으로 갱신한다.
      // 이전 회귀(OP #106214)에서는 이때 살아 있는 일반 호스트 연결이
      // 1008("host authority changed") 로 닫혔다.
      relay.reloadPublicPolicySnapshot(
        loadRelayPublicPolicySnapshot(files, "elanous.app"),
      );
      // 스냅샷에 앱이 없어 401 로 바뀐다(연결 문제와 무관한 정책 효과).
      expect((await request()).status).toBe(401);
      // 닫힘 0 — reload 뒤에도 «같은 연결»로 해제·재등록이 그대로 된다.
      // 회귀였다면 이 프레임은 "connection closed" 로 실패한다.
      await host.unregisterPublicApp({
        user: "alice",
        app: "booking",
        deploymentId: registration.deploymentId,
        grantId: registration.grantId,
      });
      await host.registerPublicApp(registration);
      const afterReload = await request();
      expect(afterReload.status).toBe(200);
      expect(await afterReload.text()).toBe("still alive");
    } finally {
      host.close();
      relay.stop();
    }
  });

  // (출처: OP #106270) ⓑ2 리터럴 — --member-service-hosts 로 결속된 호스트는
  // owner 결속 없이도 ems_ 서비스 연결로 살아 있고(회원 서버 역할), 같은
  // serverId 를 일반(emt_만) 호스트 연결로는 못 얻는다(open 4401 · #106092 ⓑ).
  test("member-service bound host stays alive as a service-only connection while a general host connection to the bound server closes 4401", async () => {
    const { files, put } = fixture();
    const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(17));
    const boundServerId = serverIdFromPublicKey(daemonKeys.publicKey);
    const signingKeys = generateKeyPairSync("ed25519");
    const der = signingKeys.publicKey.export({
      format: "der",
      type: "spki",
    }) as Buffer;
    const boundKey = der.subarray(-32).toString("base64url");
    put(files.trustedHostKeys, { [serverId]: key, [boundServerId]: boundKey });
    // 결속 서버에는 owner 핀이 없다 — member-service 결속이 유일한 자격이다.
    const memberServiceHosts = join(
      realpathSync(roots[roots.length - 1]!),
      "member-service-hosts.json",
    );
    put(memberServiceHosts, { [boundServerId]: true });
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps-service-binding.json",
    );
    const initial = loadRelayPublicPolicySnapshot(
      { ...files, memberServiceHosts },
      "elanous.app",
    );
    let registrar: ReturnType<typeof createRelayAutoAppRegistrar>;
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => ({ memberId: "owner-1" }),
      memberServiceToken: "ems_fake_test_service_token",
      ...initial,
      autoAppRegistration: {
        register: (host, owner, input) =>
          registrar.register(host, owner, input),
        unregister: (host, owner, input) =>
          registrar.unregister(host, owner, input),
        queryHandlePinByMember: (input) =>
          registrar.queryHandlePinByMember(input),
      },
    });
    registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      // 정적 스냅샷도 결속 집합(memberServiceHosts)과 함께 읽는다 — 결속
      // 서버의 «owner 없음» 은 이 집합이 있을 때만 정책상 합법이다.
      staticPolicy: () =>
        loadRelayPublicPolicySnapshot({ ...files, memberServiceHosts }, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const serviceHost = await connectRelayHost({
      relayUrl: `ws://127.0.0.1:${relay.port}/host`,
      daemonKeys,
      hostSigningKey: signingKeys.privateKey,
      getMemberServiceToken: async () => "ems_fake_test_service_token",
      handleRequest: async () => new Response("service alive", { status: 200 }),
    });
    try {
      // 결속 서버의 ems_ 서비스 연결은 owner 없이도 살아 있다 — 회원 서버
      // 역할의 «핀 읽기» 질의가 그 연결로 그대로 왕복한다(쓰기 자격은 0).
      expect(
        await serviceHost.publicHandlePinQuery("alice", "owner-1"),
      ).toBe(false);
      // 같은 결속 serverId 를 일반(emt_만) 호스트 연결로 양보하려 하면
      // open 4401 로 끊긴다 — 일반 호스트 슬롯은 이 serverId 에 없다.
      // (출처: #39116 ⓑ2 수리) 첫 일반 연결 시도는 하니스 경합으로 close
      // 4401 프레임 도달 전에 소켓이 끊겨 1006("Connection ended") 으로
      // 관측될 수 있다(원시 소켓 프로브는 항상 4401 — 제품 결함 아님).
      // 관측이 결정적으로 4401 이 될 때까지만 유한 폴링한다 — 상한 내
      // 미관측 시 실패로 마감(1006 을 기대치로 낮추지 않는다).
      const settleStepMs = 25;
      const settleLimitMs = 2_000; // 상한 출처: OP #106250 리터럴 — reload 완료 대기
      let observedClose4401 = false;
      let lastObservation = "(no observation)";
      for (
        let settleElapsed = 0;
        settleElapsed < settleLimitMs && !observedClose4401;
        settleElapsed += settleStepMs
      ) {
        const observation = await connectRelayHost({
          relayUrl: `ws://127.0.0.1:${relay.port}/host`,
          daemonKeys,
          hostSigningKey: signingKeys.privateKey,
          getMemberToken: async () => "emt_fake_test_member",
          handleRequest: async () => new Response("general", { status: 200 }),
        }).then(
          (connection) => {
            connection.close();
            return "general connection accepted";
          },
          (error: unknown) =>
            error instanceof Error ? error.message : String(error),
        );
        lastObservation = observation;
        if (observation.includes("4401")) observedClose4401 = true;
        else await new Promise((resolve) => setTimeout(resolve, settleStepMs));
      }
      if (!observedClose4401) {
        throw new Error(
          `bound general connection did not close 4401 within ${settleLimitMs}ms — last observation: ${lastObservation}`,
        );
      }
      // 서비스 연결은 여전히 살아 있다(일반 연결 거부로 끊기지 않는다).
      expect(
        await serviceHost.publicHandlePinQuery("alice", "owner-1"),
      ).toBe(false);
    } finally {
      serviceHost.close();
      relay.stop();
    }
  });

  test("claimed handle pins respect trust boundaries and collisions at the registrar level", () => {
    const { files, put } = fixture();
    const pinServerId = "b".repeat(64);
    put(files.trustedHostKeys, { [serverId]: key, [pinServerId]: key });
    put(files.hostOwnerMembers, {
      [serverId]: "owner-1",
      [pinServerId]: "owner-2",
    });
    put(files.publicHandleClaims, { fixturehome: "owner-2" });
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-pins.json",
    );
    const applied: unknown[] = [];
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => {
        applied.push(candidate);
      },
    });
    expect(() =>
      registrar.pinHandle(pinServerId, "foreign-owner", {
        user: "fixturehome",
        memberId: "foreign-owner",
      }),
    ).toThrow();
    expect(() =>
      registrar.pinHandle("0".repeat(64), "owner-2", {
        user: "fixturehome",
        memberId: "owner-2",
      }),
    ).toThrow();
    expect(() =>
      registrar.pinHandle(pinServerId, "owner-2", {
        user: "fixturehome",
        memberId: "owner-1",
      }),
    ).toThrow("auto handle pin member is not the handle owner");
    expect(() =>
      registrar.pinHandle(pinServerId, "owner-2", {
        user: "alice",
        memberId: "owner-2",
      }),
    ).toThrow();
    expect(() =>
      registrar.pinHandle(pinServerId, "owner-2", {
        user: "UP",
        memberId: "owner-2",
      }),
    ).toThrow();
    registrar.pinHandle(pinServerId, "owner-2", {
      user: "fixturehome",
      memberId: "owner-2",
    });
    registrar.pinHandle(pinServerId, "owner-2", {
      user: "fixturehome",
      memberId: "owner-2",
    });
    expect(() =>
      registrar.pinHandle(pinServerId, "owner-2", {
        user: "secondhome",
        memberId: "owner-2",
      }),
    ).toThrow();
    expect(() =>
      registrar.pinHandle(serverId, "owner-1", {
        user: "fixturehome",
        memberId: "owner-1",
      }),
    ).toThrow();
    const store = JSON.parse(readFileSync(autoRegistrations, "utf8")) as {
      pins: unknown[];
    };
    expect(store.pins).toEqual([
      { ownerId: "owner-2", serverId: pinServerId, user: "fixturehome" },
    ]);
    const snapshot = loadRelayPublicPolicySnapshot(
      { ...files, autoRegistrations },
      "elanous.app",
    );
    expect(snapshot.publicDispatchRoutes.get("fixturehome")).toEqual({
      serverId: pinServerId,
      ownerMemberId: "owner-2",
    });
    registrar.sweepExpired();
    const swept = JSON.parse(readFileSync(autoRegistrations, "utf8")) as {
      pins: unknown[];
    };
    expect(swept.pins).toEqual([
      { ownerId: "owner-2", serverId: pinServerId, user: "fixturehome" },
    ]);
    expect(applied).toHaveLength(1);
  });

  test("a server already carrying an operator dispatch route cannot claim a pin", () => {
    const { files, put } = fixture();
    put(files.trustedHostKeys, { [serverId]: key });
    put(files.hostOwnerMembers, { [serverId]: "owner-1" });
    put(files.publicDispatch, {
      routes: [{ user: "ophome", serverId, ownerMemberId: "owner-1" }],
    });
    put(files.publicRead, { apps: [{ user: "ophome", app: "tickets" }] });
    put(files.publicHandleClaims, { memberhome: "owner-1" });
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-pins-static.json",
    );
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: () => {},
    });
    expect(() =>
      registrar.pinHandle(serverId, "owner-1", {
        user: "memberhome",
        memberId: "owner-1",
      }),
    ).toThrow("auto handle pin server already routes a handle");
  });

  test("sweepExpired drops pins whose server gained an operator dispatch route", () => {
    const { files, put } = fixture();
    const pinServerId = "c".repeat(64);
    put(files.trustedHostKeys, { [serverId]: key, [pinServerId]: key });
    put(files.hostOwnerMembers, {
      [serverId]: "owner-1",
      [pinServerId]: "owner-2",
    });
    put(files.publicHandleClaims, { memberhome: "owner-2" });
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-pins-sweep.json",
    );
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: () => {},
    });
    registrar.pinHandle(pinServerId, "owner-2", {
      user: "memberhome",
      memberId: "owner-2",
    });
    put(files.publicDispatch, {
      routes: [
        { user: "alice", serverId, ownerMemberId: "owner-1" },
        { user: "ophome", serverId: pinServerId, ownerMemberId: "owner-2" },
      ],
    });
    registrar.sweepExpired();
    const store = JSON.parse(readFileSync(autoRegistrations, "utf8")) as {
      pins: unknown[];
    };
    expect(store.pins).toEqual([]);
  });

  posixTest("a failed pins store write stays unapplied and the next registrar run recovers", () => {
    const { files, put } = fixture();
    const pinServerId = "b".repeat(64);
    const pinKey = Buffer.alloc(32, 2).toString("base64url");
    put(files.trustedHostKeys, { [serverId]: key, [pinServerId]: pinKey });
    put(files.hostOwnerMembers, {
      [serverId]: "owner-1",
      [pinServerId]: "owner-2",
    });
    put(files.publicHandleClaims, { fixturehome: "owner-2" });
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-pin-write.json",
    );
    const applied: RelayPublicPolicySnapshot[] = [];
    let directorySyncs = 0;
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => applied.push(candidate),
      syncDirectory: (fd) => {
        directorySyncs += 1;
        // The marker is durable after the first sync; the rename has already
        // happened when the post-rename directory sync faults twice.
        if (directorySyncs === 2 || directorySyncs === 3)
          throw new Error("synthetic directory sync failure");
        fsyncSync(fd);
      },
    });
    expect(() =>
      registrar.pinHandle(pinServerId, "owner-2", {
        user: "fixturehome",
        memberId: "owner-2",
      }),
    ).toThrow("synthetic directory sync failure");
    expect(existsSync(autoRegistrations + ".pending")).toBe(true);
    expect(applied).toEqual([]);
    // An unacknowledged pin is never exposed: the next registrar run first
    // recovers the pre-fault store image, then the retry pin applies cleanly.
    const recovered = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => applied.push(candidate),
    });
    expect(existsSync(autoRegistrations + ".pending")).toBe(false);
    expect(applied).toEqual([]);
    recovered.pinHandle(pinServerId, "owner-2", {
      user: "fixturehome",
      memberId: "owner-2",
    });
    expect(
      applied[applied.length - 1]!.publicDispatchRoutes.get("fixturehome"),
    ).toEqual({ serverId: pinServerId, ownerMemberId: "owner-2" });
    expect(
      applied[applied.length - 1]!.publicReadableApps.has("fixturehome/home"),
    ).toBe(true);
  });

  test("authenticated product host pins its claimed handle and the public route follows the pin", async () => {
    const { files, put } = fixture();
    const daemonKeys = await generateDaemonKeyPair(new Uint8Array(32).fill(19));
    const actualServerId = serverIdFromPublicKey(daemonKeys.publicKey);
    const signingKeys = generateKeyPairSync("ed25519");
    const der = signingKeys.publicKey.export({
      format: "der",
      type: "spki",
    }) as Buffer;
    const actualKey = der.subarray(-32).toString("base64url");
    put(files.trustedHostKeys, {
      [serverId]: key,
      [actualServerId]: actualKey,
    });
    put(files.hostOwnerMembers, {
      [serverId]: "owner-1",
      [actualServerId]: "owner-4",
    });
    put(files.publicHandleClaims, { fixturehome: "owner-4" });
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-pins.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    let registrar: ReturnType<typeof createRelayAutoAppRegistrar>;
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => ({ memberId: "owner-4" }),
      ...initial,
      autoAppRegistration: {
        register: (host, owner, input) =>
          registrar.register(host, owner, input),
        unregister: (host, owner, input) =>
          registrar.unregister(host, owner, input),
        pinHandle: (host, owner, input) =>
          registrar.pinHandle(host, owner, input),
      },
    });
    registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const host = await connectRelayHost({
      relayUrl: `ws://127.0.0.1:${relay.port}/host`,
      daemonKeys,
      hostSigningKey: signingKeys.privateKey,
      getMemberToken: async () => "emt_fake_test_member",
      handleRequest: async () => new Response("home served", { status: 200 }),
    });
    const appRequest = () =>
      fetch(`http://127.0.0.1:${relay.port}/reserve`, {
        headers: { host: "home--fixturehome.elanous.app" },
      });
    try {
      expect((await appRequest()).status).toBe(404);
      await expect(host.pinPublicHandle("alice", "owner-4")).rejects.toThrow();
      await expect(host.pinPublicHandle("UP", "owner-4")).rejects.toThrow();
      await host.pinPublicHandle("fixturehome", "owner-4");
      const response = await appRequest();
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("home served");
      const store = JSON.parse(readFileSync(autoRegistrations, "utf8")) as {
        pins: unknown[];
      };
      expect(store.pins).toEqual([
        { ownerId: "owner-4", serverId: actualServerId, user: "fixturehome" },
      ]);
      await host.pinPublicHandle("fixturehome", "owner-4");
      await expect(
        host.pinPublicHandle("secondhome", "owner-4"),
      ).rejects.toThrow();
      const snapshot = loadRelayPublicPolicySnapshot(
        { ...files, autoRegistrations },
        "elanous.app",
      );
      expect(snapshot.publicDispatchRoutes.get("fixturehome")).toEqual({
        serverId: actualServerId,
        ownerMemberId: "owner-4",
      });
    } finally {
      host.close();
      relay.stop();
    }
  });

  test("grant expiry denies anonymous read even while a broken static file prevents reload", async () => {
    const { files } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const request = () =>
      fetch(`http://127.0.0.1:${relay.port}/`, {
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      registrar.register(serverId, "owner-1", {
        ownerId: "owner-1",
        serverId,
        user: "alice",
        app: "booking",
        deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
        grantId: "grant-1",
        expiresAt: new Date(Date.now() + 40).toISOString(),
      });
      expect((await request()).status).toBe(503);
      if (process.platform === "win32") writeFileSync(files.publicRead, "{");
      else chmodSync(files.publicRead, 0o644);
      expect(() =>
        loadRelayPublicPolicySnapshot(
          { ...files, autoRegistrations },
          "elanous.app",
        ),
      ).toThrow();
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect((await request()).status).toBe(401);
    } finally {
      relay.stop();
    }
  });

  test("automatic grant expiry does not override an existing static public read", async () => {
    const { files, put } = fixture();
    put(files.publicRead, {
      apps: [
        { user: "alice", app: "tickets" },
        { user: "alice", app: "booking" },
      ],
    });
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const get = () =>
      fetch(`http://127.0.0.1:${relay.port}/`, {
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      registrar.register(serverId, "owner-1", {
        ownerId: "owner-1",
        serverId,
        user: "alice",
        app: "booking",
        deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
        grantId: "grant-1",
        expiresAt: new Date(Date.now() + 40).toISOString(),
      });
      expect((await get()).status).toBe(503);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect((await get()).status).toBe(503);
    } finally {
      relay.stop();
    }
  });

  test("exact grant removal closes anonymous GET while a static policy file is corrupt", async () => {
    const { files } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const registration = {
      ownerId: "owner-1",
      serverId,
      user: "alice",
      app: "booking",
      deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
      grantId: "grant-1",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const get = () =>
      fetch(`http://127.0.0.1:${relay.port}/`, {
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      registrar.register(serverId, "owner-1", registration);
      expect((await get()).status).toBe(503);
      if (process.platform === "win32") writeFileSync(files.publicRead, "{");
      else chmodSync(files.publicRead, 0o644);
      expect(() =>
        registrar.register(serverId, "owner-1", {
          ...registration,
          app: "another",
        }),
      ).toThrow();
      registrar.unregister(serverId, "owner-1", {
        user: "alice",
        app: "booking",
        deploymentId: registration.deploymentId,
        grantId: registration.grantId,
      });
      expect((await get()).status).toBe(401);
      expect(loadAutoPublicAppRegistrations(autoRegistrations)).toEqual([]);
    } finally {
      relay.stop();
    }
  });

  posixTest("persistent post-rename sync failure blocks reload and restart; retirement closes live GET", async () => {
    const { files } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    let fault = false;
    let syncCount = 0;
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
      syncDirectory: (fd) => {
        if (fault && ++syncCount >= 2)
          throw new Error("synthetic directory sync failure");
        fsyncSync(fd);
      },
    });
    const registration = {
      ownerId: "owner-1",
      serverId,
      user: "alice",
      app: "booking",
      deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
      grantId: "grant-1",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const get = () =>
      fetch(`http://127.0.0.1:${relay.port}/`, {
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      registrar.register(serverId, "owner-1", registration);
      expect((await get()).status).toBe(503);
      fault = true;
      syncCount = 0;
      expect(() =>
        registrar.unregister(serverId, "owner-1", {
          user: "alice",
          app: "booking",
          deploymentId: registration.deploymentId,
          grantId: registration.grantId,
        }),
      ).toThrow();
      expect(existsSync(autoRegistrations + ".pending")).toBe(true);
      expect(() =>
        loadRelayPublicPolicySnapshot(
          { ...files, autoRegistrations },
          "elanous.app",
        ),
      ).toThrow();
      expect((await get()).status).toBe(401);
      expect(() =>
        registrar.unregister(serverId, "owner-1", {
          user: "alice",
          app: "booking",
          deploymentId: registration.deploymentId,
          grantId: registration.grantId,
        }),
      ).toThrow("synthetic directory sync failure");
      expect(existsSync(autoRegistrations + ".pending")).toBe(true);
      expect((await get()).status).toBe(401);
      fault = false;
      registrar.unregister(serverId, "owner-1", {
        user: "alice",
        app: "booking",
        deploymentId: registration.deploymentId,
        grantId: registration.grantId,
      });
      expect(existsSync(autoRegistrations + ".pending")).toBe(false);
      expect(loadAutoPublicAppRegistrations(autoRegistrations)).toEqual([]);
      relay.reloadPublicPolicySnapshot(
        loadRelayPublicPolicySnapshot(
          { ...files, autoRegistrations },
          "elanous.app",
        ),
      );
      expect((await get()).status).toBe(401);
    } finally {
      relay.stop();
    }
  });

  posixTest("post-rename registration sync failure never opens an unacknowledged GET", async () => {
    const { files } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    let syncCount = 0;
    let fault = true;
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
      syncDirectory: (fd) => {
        if (fault && ++syncCount >= 2)
          throw new Error("synthetic directory sync failure");
        fsyncSync(fd);
      },
    });
    try {
      expect(() =>
        registrar.register(serverId, "owner-1", {
          ownerId: "owner-1",
          serverId,
          user: "alice",
          app: "booking",
          deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
          grantId: "grant-1",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toThrow();
      expect(existsSync(autoRegistrations + ".pending")).toBe(true);
      expect(() =>
        loadRelayPublicPolicySnapshot(
          { ...files, autoRegistrations },
          "elanous.app",
        ),
      ).toThrow();
      expect(
        (
          await fetch(`http://127.0.0.1:${relay.port}/`, {
            headers: { host: "booking--alice.elanous.app" },
          })
        ).status,
      ).toBe(401);
      // A separate process runs the same startup loader after the fault clears.
      fault = false;
      const startup = Bun.spawn(
        [
          process.execPath,
          "-e",
          `
        import { ensureRelayAutoRegistrationFile, loadRelayPublicPolicySnapshot } from
          ${JSON.stringify(new URL("./public-app-auto-registration.ts", import.meta.url).href)};
        const path = ${JSON.stringify(autoRegistrations)};
        const files = ${JSON.stringify({ ...files, autoRegistrations })};
        ensureRelayAutoRegistrationFile(path);
        const policy = loadRelayPublicPolicySnapshot(files, 'elanous.app');
        if (policy.publicReadableApps.has('alice/booking')) process.exit(2);
      `,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      expect(await startup.exited).toBe(0);
      expect(existsSync(autoRegistrations + ".pending")).toBe(false);
      expect(loadAutoPublicAppRegistrations(autoRegistrations)).toEqual([]);
      const restarted = loadRelayPublicPolicySnapshot(
        { ...files, autoRegistrations },
        "elanous.app",
      );
      relay.reloadPublicPolicySnapshot(restarted);
      expect(
        (
          await fetch(`http://127.0.0.1:${relay.port}/`, {
            headers: { host: "booking--alice.elanous.app" },
          })
        ).status,
      ).toBe(401);
    } finally {
      relay.stop();
    }
  });

  test("registrar apply updates timer fingerprint before a file reverts to its prior policy", async () => {
    const { files, put } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    const allFiles = { ...files, autoRegistrations };
    // The same reloader methods are used by relay-cli registrar.apply and its timer.
    const reloader = createRelayPublicPolicyReloader(
      initial,
      () => loadRelayPublicPolicySnapshot(allFiles, "elanous.app"),
      (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    );
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: reloader.apply,
    });
    const get = () =>
      fetch(`http://127.0.0.1:${relay.port}/`, {
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      registrar.register(serverId, "owner-1", {
        ownerId: "owner-1",
        serverId,
        user: "alice",
        app: "booking",
        deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
        grantId: "grant-1",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect((await get()).status).toBe(503);
      put(autoRegistrations, { apps: [] });
      expect(reloader.refresh()).toBe(true);
      expect((await get()).status).toBe(401);
      expect(reloader.refresh()).toBe(false);
    } finally {
      relay.stop();
    }
  });

  test("removing the pinned handle retires its app registration before a later pin can reuse it", async () => {
    const { files, put } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const request = () =>
      fetch(`http://127.0.0.1:${relay.port}/`, {
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      registrar.register(serverId, "owner-1", {
        ownerId: "owner-1",
        serverId,
        user: "alice",
        app: "booking",
        deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
        grantId: "grant-1",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect((await request()).status).toBe(503);
      put(files.publicDispatch, {
        routes: [{ user: "bobby", serverId, ownerMemberId: "owner-1" }],
      });
      put(files.publicRead, { apps: [{ user: "bobby", app: "tickets" }] });
      registrar.sweepExpired();
      expect(loadAutoPublicAppRegistrations(autoRegistrations)).toEqual([]);
      expect((await request()).status).toBe(404);
      put(files.publicDispatch, {
        routes: [{ user: "alice", serverId, ownerMemberId: "owner-1" }],
      });
      put(files.publicRead, { apps: [{ user: "alice", app: "tickets" }] });
      relay.reloadPublicPolicySnapshot(
        loadRelayPublicPolicySnapshot(
          { ...files, autoRegistrations },
          "elanous.app",
        ),
      );
      expect((await request()).status).toBe(401);
    } finally {
      relay.stop();
    }
  });

  test("completed owner rotation revokes an old auto app instead of retaining the old snapshot", async () => {
    const { files, put } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
    });
    const request = () =>
      fetch(`http://127.0.0.1:${relay.port}/`, {
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      const registration = {
        ownerId: "owner-1",
        serverId,
        user: "alice",
        app: "booking",
        deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
        grantId: "grant-1",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      registrar.register(serverId, "owner-1", registration);
      expect((await request()).status).toBe(503);
      put(files.hostOwnerMembers, { [serverId]: "owner-2" });
      put(files.publicDispatch, {
        routes: [{ user: "alice", serverId, ownerMemberId: "owner-2" }],
      });
      registrar.sweepExpired();
      expect(loadAutoPublicAppRegistrations(autoRegistrations)).toEqual([]);
      expect((await request()).status).toBe(401);
      expect(() =>
        registrar.register(serverId, "owner-1", registration),
      ).toThrow();
    } finally {
      relay.stop();
    }
  });

  posixTest("owner rotation plus post-rename sync failure withdraws live GET and recovers the exact retirement", async () => {
    const { files, put } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    let fault = false;
    let syncCount = 0;
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
      syncDirectory: (fd) => {
        if (fault && ++syncCount >= 2)
          throw new Error("synthetic directory sync failure");
        fsyncSync(fd);
      },
    });
    const request = () =>
      fetch(`http://127.0.0.1:${relay.port}/`, {
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      registrar.register(serverId, "owner-1", {
        ownerId: "owner-1",
        serverId,
        user: "alice",
        app: "booking",
        deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
        grantId: "grant-1",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect((await request()).status).toBe(503);
      put(files.hostOwnerMembers, { [serverId]: "owner-2" });
      put(files.publicDispatch, {
        routes: [{ user: "alice", serverId, ownerMemberId: "owner-2" }],
      });
      fault = true;
      syncCount = 0;
      expect(() => registrar.sweepExpired()).toThrow(
        "synthetic directory sync failure",
      );
      expect(existsSync(autoRegistrations + ".pending")).toBe(true);
      expect((await request()).status).toBe(401);
      expect(() =>
        loadRelayPublicPolicySnapshot(
          { ...files, autoRegistrations },
          "elanous.app",
        ),
      ).toThrow();
      fault = false;
      registrar.sweepExpired();
      expect(existsSync(autoRegistrations + ".pending")).toBe(false);
      expect(loadAutoPublicAppRegistrations(autoRegistrations)).toEqual([]);
      expect((await request()).status).toBe(401);
      relay.reloadPublicPolicySnapshot(
        loadRelayPublicPolicySnapshot(
          { ...files, autoRegistrations },
          "elanous.app",
        ),
      );
      expect((await request()).status).toBe(401);
    } finally {
      relay.stop();
    }
  });

  posixTest("removed handle pin plus post-rename sync failure cannot keep the former app reachable", async () => {
    const { files, put } = fixture();
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-apps.json",
    );
    const initial = loadRelayPublicPolicySnapshot(files, "elanous.app");
    const relay = startRelayServer({
      port: 0,
      hostname: "127.0.0.1",
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async () => null,
      ...initial,
    });
    let fault = false;
    let syncCount = 0;
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: (candidate) => relay.reloadPublicPolicySnapshot(candidate),
      syncDirectory: (fd) => {
        if (fault && ++syncCount >= 2)
          throw new Error("synthetic directory sync failure");
        fsyncSync(fd);
      },
    });
    const request = () =>
      fetch(`http://127.0.0.1:${relay.port}/`, {
        headers: { host: "booking--alice.elanous.app" },
      });
    try {
      registrar.register(serverId, "owner-1", {
        ownerId: "owner-1",
        serverId,
        user: "alice",
        app: "booking",
        deploymentId: "dyn-12345678-1234-4123-8123-123456789abc",
        grantId: "grant-1",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect((await request()).status).toBe(503);
      put(files.publicDispatch, {
        routes: [{ user: "bobby", serverId, ownerMemberId: "owner-1" }],
      });
      put(files.publicRead, { apps: [{ user: "bobby", app: "tickets" }] });
      fault = true;
      syncCount = 0;
      expect(() => registrar.sweepExpired()).toThrow(
        "synthetic directory sync failure",
      );
      expect((await request()).status).toBe(404);
      expect(existsSync(autoRegistrations + ".pending")).toBe(true);
      fault = false;
      registrar.sweepExpired();
      expect(loadAutoPublicAppRegistrations(autoRegistrations)).toEqual([]);
      expect(existsSync(autoRegistrations + ".pending")).toBe(false);
      expect((await request()).status).toBe(404);
    } finally {
      relay.stop();
    }
  });

  describe("auto handle pin claims", () => {
    const setup = (claims: Record<string, string>) => {
      const { files, put } = fixture();
      const pinServerId = "b".repeat(64);
      const bobServerId = "c".repeat(64);
      put(files.trustedHostKeys, {
        [serverId]: key,
        [pinServerId]: key,
        [bobServerId]: key,
      });
      put(files.hostOwnerMembers, {
        [serverId]: "owner-1",
        [pinServerId]: "owner-2",
        [bobServerId]: "owner-3",
      });
      put(files.publicHandleClaims, claims);
      const autoRegistrations = join(
        realpathSync(roots[roots.length - 1]!),
        "auto-pins-claims.json",
      );
      const registrar = createRelayAutoAppRegistrar({
        file: autoRegistrations,
        domain: "elanous.app",
        staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
        apply: () => {},
      });
      return { registrar, files, autoRegistrations, bobServerId };
    };

    test("P1: a handle claimed by another owner refuses the pin while the claiming owner pins cleanly", () => {
      const { registrar, files, autoRegistrations, bobServerId } = setup({
        bobhandle: "owner-3",
      });
      const pinServerId = "b".repeat(64);
      expect(() =>
        registrar.pinHandle(pinServerId, "owner-2", {
          user: "bobhandle",
          memberId: "owner-2",
        }),
      ).toThrow("auto handle pin member has not claimed the handle");
      expect(() =>
        registrar.pinHandle(bobServerId, "owner-3", {
          user: "bobhandle",
          memberId: "owner-3",
        }),
      ).not.toThrow();
      expect(
        loadRelayPublicPolicySnapshot(
          { ...files, autoRegistrations },
          "elanous.app",
        ).publicDispatchRoutes.get("bobhandle"),
      ).toEqual({ serverId: bobServerId, ownerMemberId: "owner-3" });
    });

    test("P2: without a claim every auto pin fails closed", () => {
      const { registrar } = setup({});
      const pinServerId = "b".repeat(64);
      expect(() =>
        registrar.pinHandle(pinServerId, "owner-2", {
          user: "nobodyclaimed",
          memberId: "owner-2",
        }),
      ).toThrow("auto handle pin member has not claimed the handle");
    });

    test("P3b: a claim owned by a different member cannot be spoofed via a multi-member host", () => {
      const { registrar } = setup({ xhandle: "member-x" });
      const pinServerId = "b".repeat(64);
      expect(() =>
        registrar.pinHandle(pinServerId, "owner-2", {
          user: "xhandle",
          memberId: "owner-2",
        }),
      ).toThrow("auto handle pin member has not claimed the handle");
    });
  });
});

// (출처: #39121 · OP #106416) Literal tests for the member «pin read» query: a
// handle carrying an operator dispatch route never gains a dynamic pin
// (pinHandle refuses it as a dispatch-table collision), so the query must
// answer «pinned» from the operator-verified static claim alone (①) while
// another member (②) and unclaimed handles (③) stay unpinned; an existing
// dynamic pin (④) keeps answering pinned.
describe("member handle pin query honors operator-verified static claims", () => {
  const setupPinQuery = (claims: Record<string, string>) => {
    const { files, put } = fixture();
    const pinServerId = "b".repeat(64);
    put(files.trustedHostKeys, { [serverId]: key, [pinServerId]: key });
    put(files.hostOwnerMembers, {
      [serverId]: "owner-1",
      [pinServerId]: "owner-2",
    });
    put(files.publicDispatch, {
      routes: [{ user: "ophome", serverId, ownerMemberId: "owner-1" }],
    });
    put(files.publicRead, { apps: [{ user: "ophome", app: "tickets" }] });
    put(files.publicHandleClaims, claims);
    const autoRegistrations = join(
      realpathSync(roots[roots.length - 1]!),
      "auto-pin-query.json",
    );
    const registrar = createRelayAutoAppRegistrar({
      file: autoRegistrations,
      domain: "elanous.app",
      staticPolicy: () => loadRelayPublicPolicySnapshot(files, "elanous.app"),
      apply: () => {},
    });
    return { files, put, registrar, pinServerId };
  };

  test("① operator-verified static claim answers pinned without a dynamic pin", () => {
    const { registrar } = setupPinQuery({ ophome: "owner-1" });
    expect(
      registrar.queryHandlePinByMember({
        user: "ophome",
        memberId: "owner-1",
      }),
    ).toBe(true);
  });

  test("② the same claimed handle queried as another member answers unpinned", () => {
    const { registrar } = setupPinQuery({ ophome: "owner-1" });
    expect(
      registrar.queryHandlePinByMember({
        user: "ophome",
        memberId: "owner-2",
      }),
    ).toBe(false);
  });

  test("③ a handle without a claim and without a dynamic pin answers unpinned", () => {
    const { registrar } = setupPinQuery({ ophome: "owner-1" });
    expect(
      registrar.queryHandlePinByMember({
        user: "nobodyclaimed",
        memberId: "owner-1",
      }),
    ).toBe(false);
  });

  test("⑤ claims enumeration lists only the authenticated host's owner claims (restart replay source)", () => {
    const { registrar, pinServerId } = setupPinQuery({
      ophome: "owner-1",
      memberhome: "owner-2",
      otherhome: "owner-3",
    });
    expect(registrar.queryHandleClaims(serverId, "owner-1")).toEqual([
      { handle: "ophome", memberId: "owner-1" },
    ]);
    expect(registrar.queryHandleClaims(pinServerId, "owner-2")).toEqual([
      { handle: "memberhome", memberId: "owner-2" },
    ]);
    // 소유 결속이 다른 호스트/회원 조합 → 빈 목록(fail-closed)
    expect(registrar.queryHandleClaims(serverId, "owner-2")).toEqual([]);
  });

  test("④ an existing dynamic pin keeps answering pinned", () => {
    const { files, put, registrar, pinServerId } = setupPinQuery({
      memberhome: "owner-2",
    });
    registrar.pinHandle(pinServerId, "owner-2", {
      user: "memberhome",
      memberId: "owner-2",
    });
    // Drop the claim after the pin: the dynamic pin alone must answer true.
    put(files.publicHandleClaims, {});
    expect(
      registrar.queryHandlePinByMember({
        user: "memberhome",
        memberId: "owner-2",
      }),
    ).toBe(true);
  });
});
